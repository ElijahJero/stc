import crypto from 'node:crypto';
import { SCOPES } from './config.js';
import { sessionCookie, clearSessionCookie, signSessionId } from './session.js';
import { getAppToken, refreshUserToken, twitchForm, validateToken } from './helix.js';

const AUTHORIZE_URL = 'https://id.twitch.tv/oauth2/authorize';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const DEVICE_URL = 'https://id.twitch.tv/oauth2/device';

const STATE_TTL_MS = 10 * 60 * 1000;

export function createOAuthState(secret, returnTo = '/') {
  const payload = Buffer.from(JSON.stringify({
    n: crypto.randomBytes(16).toString('base64url'),
    r: safeReturnTo(returnTo),
    e: Date.now() + STATE_TTL_MS,
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function readOAuthState(secret, state) {
  if (!secret || !state || !state.includes('.')) return null;
  const idx = state.lastIndexOf('.');
  const payload = state.slice(0, idx);
  const sig = state.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.e || Number(data.e) < Date.now()) return null;
    return { returnTo: safeReturnTo(data.r) };
  } catch {
    return null;
  }
}

export function buildAuthorizeUrl({ clientId, redirectUri, state, scopes = SCOPES }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  return url.toString();
}

export function consumeOAuthState(store, state) {
  if (!state) return null;
  return store.takeState(state);
}

export function safeReturnTo(value) {
  const raw = String(value || '/').trim();
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/';
  return raw;
}

export class AuthService {
  constructor({ config, store, helix }) {
    this.config = config;
    this.store = store;
    this.helix = helix;
    this.appToken = null;
    this.validatedAt = new Map();
  }

  cookieOptions() {
    return { secure: this.config.cookieSecure };
  }

  async getAppAccessToken() {
    if (this.appToken && this.appToken.expiresAt > Date.now() + 60_000) {
      return this.appToken.accessToken;
    }
    const body = await getAppToken({
      clientId: this.config.clientId,
      clientSecret: this.config.clientSecret,
    });
    this.appToken = {
      accessToken: body.access_token,
      expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    };
    return this.appToken.accessToken;
  }

  startRedirect(returnTo = '/') {
    const state = createOAuthState(this.config.sessionSecret, returnTo);
    this.store.putState(state, { returnTo: safeReturnTo(returnTo) });
    return buildAuthorizeUrl({
      clientId: this.config.clientId,
      redirectUri: this.config.redirectUri,
      state,
    });
  }

  async finishRedirect({ code, state }) {
    const saved = readOAuthState(this.config.sessionSecret, state) || consumeOAuthState(this.store, state);
    if (!saved) {
      const err = new Error('Invalid or expired OAuth state');
      err.status = 400;
      throw err;
    }
    const tokens = await twitchForm(TOKEN_URL, {
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri,
    });
    const sessionId = await this.#createSessionFromTokens(tokens);
    return { sessionId, returnTo: saved.returnTo || '/' };
  }

  async startDevice() {
    const body = await twitchForm(DEVICE_URL, {
      client_id: this.config.clientId,
      scopes: SCOPES.join(' '),
    });
    const pollId = crypto.randomBytes(16).toString('base64url');
    this.store.putDevice(pollId, {
      deviceCode: body.device_code,
      interval: Number(body.interval) || 5,
      expiresAt: Date.now() + (Number(body.expires_in) || 1800) * 1000,
    });
    return {
      pollId,
      userCode: body.user_code,
      verificationUri: body.verification_uri || 'https://www.twitch.tv/activate',
      expiresIn: Number(body.expires_in) || 1800,
      interval: Number(body.interval) || 5,
    };
  }

  async pollDevice(pollId) {
    const pending = this.store.getDevice(pollId);
    if (!pending) {
      const err = new Error('Unknown or expired device login');
      err.status = 400;
      throw err;
    }
    if (Date.now() > pending.expiresAt) {
      this.store.deleteDevice(pollId);
      const err = new Error('Device login expired');
      err.status = 400;
      throw err;
    }
    try {
      const tokens = await twitchForm(TOKEN_URL, {
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        scopes: SCOPES.join(' '),
        device_code: pending.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      this.store.deleteDevice(pollId);
      const sessionId = await this.#createSessionFromTokens(tokens);
      return { status: 'complete', sessionId };
    } catch (err) {
      const code = String(err.body?.message || err.body?.error || err.message || '');
      if (code.includes('authorization_pending') || code.includes('slow_down')) {
        return { status: 'pending', interval: pending.interval };
      }
      throw err;
    }
  }

  async getSession(req) {
    const id = this.store.readCookie(req);
    const session = this.store.get(id);
    if (!session) return null;
    try {
      return await this.#ensureFresh(id, session);
    } catch {
      this.store.destroy(id);
      this.validatedAt.delete(id);
      return null;
    }
  }

  logout(req) {
    const id = this.store.readCookie(req);
    this.store.destroy(id);
    this.validatedAt.delete(id);
  }

  setSessionHeader(sessionId) {
    return sessionCookie(signSessionId(sessionId, this.config.sessionSecret), this.cookieOptions());
  }

  clearSessionHeader() {
    return clearSessionCookie(this.cookieOptions());
  }

  async #createSessionFromTokens(tokens) {
    const profile = await validateToken(tokens.access_token);
    const user = await this.helix.getCurrentUser(tokens.access_token);
    return this.store.create({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + (Number(tokens.expires_in) || Number(profile.expires_in) || 14400) * 1000,
      scopes: tokens.scope || profile.scopes || [],
      user: {
        id: user?.id || profile.user_id,
        login: user?.login || profile.login,
        displayName: user?.display_name || user?.login || profile.login,
        profileImage: user?.profile_image_url || '',
      },
    });
  }

  async #ensureFresh(id, session) {
    const lastValidated = this.validatedAt.get(id) || 0;
    if (session.expiresAt > Date.now() + 120_000 && Date.now() - lastValidated < 5 * 60_000) {
      return session;
    }
    if (session.expiresAt > Date.now() + 120_000) {
      try {
        await validateToken(session.accessToken);
        this.validatedAt.set(id, Date.now());
        return session;
      } catch {
        // fall through to refresh
      }
    }
    if (!session.refreshToken) throw new Error('Session expired');
    const tokens = await refreshUserToken({
      clientId: this.config.clientId,
      clientSecret: this.config.clientSecret,
      refreshToken: session.refreshToken,
    });
    const next = this.store.update(id, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || session.refreshToken,
      expiresAt: Date.now() + (Number(tokens.expires_in) || 14400) * 1000,
      scopes: tokens.scope || session.scopes,
    });
    this.validatedAt.set(id, Date.now());
    return next;
  }
}
