const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const HELIX = 'https://api.twitch.tv/helix';

export function mapHelixError(status, body) {
  const message =
    (body && (body.message || body.error_description || body.error)) ||
    `Twitch API error (${status})`;
  return { status, error: String(message) };
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export async function twitchForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await readJson(res);
  if (!res.ok) {
    const err = new Error(mapHelixError(res.status, body).error);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

export async function validateToken(accessToken) {
  const res = await fetch(VALIDATE_URL, {
    headers: { Authorization: `OAuth ${accessToken}` },
  });
  const body = await readJson(res);
  if (!res.ok) {
    const err = new Error(mapHelixError(res.status, body).error);
    err.status = res.status;
    throw err;
  }
  return body;
}

export async function refreshUserToken({ clientId, clientSecret, refreshToken }) {
  return twitchForm(TOKEN_URL, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

export async function getAppToken({ clientId, clientSecret }) {
  return twitchForm(TOKEN_URL, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
  });
}

export class HelixClient {
  constructor({ clientId, getAppAccessToken }) {
    this.clientId = clientId;
    this.getAppAccessToken = getAppAccessToken;
    this.userCache = new Map();
  }

  async request(pathname, { method = 'GET', token, query, body, app = false } = {}) {
    const access = token || (app ? await this.getAppAccessToken() : '');
    if (!access) {
      const err = new Error('Missing Twitch access token');
      err.status = 401;
      throw err;
    }
    const url = new URL(pathname.startsWith('http') ? pathname : `${HELIX}${pathname}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${access}`,
        'Client-Id': this.clientId,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = res.status === 204 ? {} : await readJson(res);
    if (!res.ok) {
      const mapped = mapHelixError(res.status, payload);
      const err = new Error(mapped.error);
      err.status = mapped.status;
      err.body = payload;
      throw err;
    }
    return payload;
  }

  async getUserByLogin(login, token) {
    const key = login.toLowerCase();
    if (this.userCache.has(key)) return this.userCache.get(key);
    const payload = await this.request('/users', {
      token,
      app: !token,
      query: { login: key },
    });
    const user = payload.data?.[0] || null;
    if (user) this.userCache.set(key, user);
    return user;
  }

  async getCurrentUser(token) {
    const payload = await this.request('/users', { token });
    return payload.data?.[0] || null;
  }
}
