import { safeReturnTo } from './auth.js';
import { fetchThirdPartyEmotes } from './emotes.js';

function json(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

function requireConfigured(config, res) {
  if (config.configured) return true;
  json(res, 503, { error: 'Twitch app is not configured. Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.' });
  return false;
}

async function requireSession(auth, req, res) {
  const session = await auth.getSession(req);
  if (!session) {
    json(res, 401, { error: 'Sign in with Twitch to continue.' });
    return null;
  }
  return session;
}

function channelLogin(url, body = {}) {
  return String(url.searchParams.get('channel') || body.channel || '')
    .trim()
    .replace(/^#/, '')
    .toLowerCase();
}

async function resolveChannel(helix, session, login) {
  if (!login) {
    const err = new Error('channel is required');
    err.status = 400;
    throw err;
  }
  const user = await helix.getUserByLogin(login, session.accessToken);
  if (!user) {
    const err = new Error('Channel not found');
    err.status = 404;
    throw err;
  }
  return user;
}

async function probeModerator(helix, session, broadcasterId) {
  if (session.user.id === broadcasterId) return true;
  try {
    await helix.request('/chat/pins', {
      token: session.accessToken,
      query: { broadcaster_id: broadcasterId, moderator_id: session.user.id },
    });
    return true;
  } catch {
    try {
      await helix.request('/chat/chatters', {
        token: session.accessToken,
        query: { broadcaster_id: broadcasterId, moderator_id: session.user.id, first: 1 },
      });
      return true;
    } catch {
      return false;
    }
  }
}

function badgeCatalog(payload) {
  const catalog = {};
  for (const set of payload.data || []) {
    catalog[set.set_id] = {};
    for (const version of set.versions || []) {
      catalog[set.set_id][version.id] = {
        title: version.title || set.set_id,
        image: version.image_url_2x || version.image_url_1x,
      };
    }
  }
  return catalog;
}

function flattenEmotes(payload) {
  return (payload.data || []).map((emote) => ({
    id: emote.id,
    name: emote.name,
    images: emote.images || {},
    format: emote.format || [],
    emoteType: emote.emote_type || '',
  }));
}

export async function handleApi(req, res, { url, config, auth, helix, hub }) {
  const { pathname } = url;

  if (pathname === '/api/config' && req.method === 'GET') {
    json(res, 200, {
      configured: config.configured,
      publicUrl: config.publicUrl,
      redirectUri: config.redirectUri,
    });
    return true;
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    const session = await auth.getSession(req);
    if (!session) {
      json(res, 401, { error: 'signed out', configured: config.configured });
      return true;
    }
    json(res, 200, {
      user: session.user,
      scopes: session.scopes || [],
    });
    return true;
  }

  if (pathname === '/auth/twitch' && req.method === 'GET') {
    if (!requireConfigured(config, res)) return true;
    const returnTo = safeReturnTo(url.searchParams.get('return') || '/');
    res.writeHead(302, { Location: auth.startRedirect(returnTo) });
    res.end();
    return true;
  }

  if (pathname === '/auth/callback' && req.method === 'GET') {
    if (!requireConfigured(config, res)) return true;
    const error = url.searchParams.get('error');
    if (error) {
      const description = url.searchParams.get('error_description') || error;
      res.writeHead(302, {
        Location: `/?auth_error=${encodeURIComponent(error)}&auth_error_description=${encodeURIComponent(description)}`,
      });
      res.end();
      return true;
    }
    try {
      const result = await auth.finishRedirect({
        code: url.searchParams.get('code') || '',
        state: url.searchParams.get('state') || '',
      });
      res.writeHead(302, {
        Location: result.returnTo || '/',
        'Set-Cookie': auth.setSessionHeader(result.sessionId),
      });
      res.end();
    } catch (err) {
      res.writeHead(302, {
        Location: `/?auth_error=${encodeURIComponent(err.message || 'signin_failed')}`,
      });
      res.end();
    }
    return true;
  }

  if (pathname === '/auth/device' && req.method === 'POST') {
    if (!requireConfigured(config, res)) return true;
    try {
      json(res, 200, await auth.startDevice());
    } catch (err) {
      json(res, err.status || 500, { error: err.message });
    }
    return true;
  }

  if (pathname === '/auth/device/poll' && req.method === 'POST') {
    if (!requireConfigured(config, res)) return true;
    try {
      const body = await readBody(req);
      const result = await auth.pollDevice(body.pollId);
      if (result.status === 'complete') {
        json(res, 200, { status: 'complete' }, { 'Set-Cookie': auth.setSessionHeader(result.sessionId) });
      } else {
        json(res, 200, result);
      }
    } catch (err) {
      json(res, err.status || 500, { error: err.message });
    }
    return true;
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    auth.logout(req);
    json(res, 200, { ok: true }, { 'Set-Cookie': auth.clearSessionHeader() });
    return true;
  }

  if (!pathname.startsWith('/api/')) return false;
  if (!requireConfigured(config, res)) return true;
  const session = await requireSession(auth, req, res);
  if (!session) return true;

  if ((pathname === '/api/channels' || pathname === '/api/admin/channels') && req.method === 'GET') {
    json(res, 200, { channels: hub?.listActive?.() || [] });
    return true;
  }

  try {
    if (pathname === '/api/channel' && req.method === 'GET') {
      const login = channelLogin(url);
      const broadcaster = await resolveChannel(helix, session, login);
      const canModerate = await probeModerator(helix, session, broadcaster.id);
      json(res, 200, {
        id: broadcaster.id,
        login: broadcaster.login,
        displayName: broadcaster.display_name,
        profileImage: broadcaster.profile_image_url,
        isBroadcaster: session.user.id === broadcaster.id,
        canModerate,
      });
      return true;
    }

    if (pathname === '/api/badges' && req.method === 'GET') {
      const login = channelLogin(url);
      const broadcaster = login ? await resolveChannel(helix, session, login) : null;
      const global = await helix.request('/chat/badges/global', { app: true });
      const channel = broadcaster
        ? await helix.request('/chat/badges', { app: true, query: { broadcaster_id: broadcaster.id } })
        : { data: [] };
      json(res, 200, {
        global: badgeCatalog(global),
        channel: badgeCatalog(channel),
      });
      return true;
    }

    if (pathname === '/api/emotes' && req.method === 'GET') {
      const login = channelLogin(url);
      const broadcaster = await resolveChannel(helix, session, login);
      const [global, channelEmotes, user, thirdParty] = await Promise.all([
        helix.request('/chat/emotes/global', { token: session.accessToken }),
        helix.request('/chat/emotes', { token: session.accessToken, query: { broadcaster_id: broadcaster.id } }),
        helix.request('/chat/emotes/user', {
          token: session.accessToken,
          query: { user_id: session.user.id, broadcaster_id: broadcaster.id },
        }),
        fetchThirdPartyEmotes({ channelLogin: broadcaster.login, channelId: broadcaster.id }),
      ]);
      json(res, 200, {
        global: flattenEmotes(global).map((emote) => ({ ...emote, group: 'Twitch global', provider: 'twitch' })),
        channel: flattenEmotes(channelEmotes).map((emote) => ({ ...emote, group: 'Twitch channel', provider: 'twitch' })),
        user: flattenEmotes(user).map((emote) => ({ ...emote, group: 'Your Twitch emotes', provider: 'twitch' })),
        thirdParty,
      });
      return true;
    }

    if (pathname === '/api/chat/send' && req.method === 'POST') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      const message = String(body.message || '').trim();
      if (!message) {
        json(res, 400, { error: 'message is required' });
        return true;
      }
      const payload = await helix.request('/chat/messages', {
        method: 'POST',
        token: session.accessToken,
        body: {
          broadcaster_id: broadcaster.id,
          sender_id: session.user.id,
          message,
          ...(body.replyParentMessageId ? { reply_parent_message_id: body.replyParentMessageId } : {}),
          ...(body.pin ? { pin: true } : {}),
        },
      });
      json(res, 200, payload.data?.[0] || { ok: true });
      return true;
    }

    if (pathname === '/api/chat/pins' && req.method === 'GET') {
      const broadcaster = await resolveChannel(helix, session, channelLogin(url));
      try {
        const payload = await helix.request('/chat/pins', {
          token: session.accessToken,
          query: { broadcaster_id: broadcaster.id, moderator_id: session.user.id },
        });
        json(res, 200, { pin: payload.data?.[0] || null, available: true });
      } catch (err) {
        json(res, 200, { pin: null, available: false, error: err.message });
      }
      return true;
    }

    if (pathname === '/api/chat/pins' && req.method === 'PUT') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      await helix.request('/chat/pins', {
        method: 'PUT',
        token: session.accessToken,
        query: {
          broadcaster_id: broadcaster.id,
          moderator_id: session.user.id,
          message_id: body.messageId,
          duration_seconds: body.durationSeconds,
        },
      });
      json(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/api/chat/pins' && req.method === 'DELETE') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      await helix.request('/chat/pins', {
        method: 'DELETE',
        token: session.accessToken,
        query: {
          broadcaster_id: broadcaster.id,
          moderator_id: session.user.id,
          message_id: body.messageId,
        },
      });
      json(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/api/chatters' && req.method === 'GET') {
      const broadcaster = await resolveChannel(helix, session, channelLogin(url));
      const payload = await helix.request('/chat/chatters', {
        token: session.accessToken,
        query: { broadcaster_id: broadcaster.id, moderator_id: session.user.id, first: 1000 },
      });
      json(res, 200, { chatters: payload.data || [], total: payload.total || 0 });
      return true;
    }

    if (pathname === '/api/chat/settings' && req.method === 'GET') {
      const broadcaster = await resolveChannel(helix, session, channelLogin(url));
      const payload = await helix.request('/chat/settings', {
        token: session.accessToken,
        query: { broadcaster_id: broadcaster.id, moderator_id: session.user.id },
      });
      json(res, 200, { settings: payload.data?.[0] || {} });
      return true;
    }

    if (pathname === '/api/chat/settings' && req.method === 'PATCH') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      const payload = await helix.request('/chat/settings', {
        method: 'PATCH',
        token: session.accessToken,
        query: { broadcaster_id: broadcaster.id, moderator_id: session.user.id },
        body: body.settings || {},
      });
      json(res, 200, { settings: payload.data?.[0] || {} });
      return true;
    }

    if (pathname === '/api/moderation/messages' && req.method === 'DELETE') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      await helix.request('/moderation/chat', {
        method: 'DELETE',
        token: session.accessToken,
        query: {
          broadcaster_id: broadcaster.id,
          moderator_id: session.user.id,
          message_id: body.messageId,
        },
      });
      json(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/api/moderation/ban' && req.method === 'POST') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      await helix.request('/moderation/bans', {
        method: 'POST',
        token: session.accessToken,
        query: { broadcaster_id: broadcaster.id, moderator_id: session.user.id },
        body: {
          data: {
            user_id: body.userId,
            ...(body.duration ? { duration: Number(body.duration) } : {}),
            ...(body.reason ? { reason: String(body.reason) } : {}),
          },
        },
      });
      json(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/api/moderation/ban' && req.method === 'DELETE') {
      const body = await readBody(req);
      const broadcaster = await resolveChannel(helix, session, channelLogin(url, body));
      await helix.request('/moderation/bans', {
        method: 'DELETE',
        token: session.accessToken,
        query: {
          broadcaster_id: broadcaster.id,
          moderator_id: session.user.id,
          user_id: body.userId,
        },
      });
      json(res, 200, { ok: true });
      return true;
    }
  } catch (err) {
    json(res, err.status || 500, { error: err.message || 'Request failed' });
    return true;
  }

  json(res, 404, { error: 'not found' });
  return true;
}
