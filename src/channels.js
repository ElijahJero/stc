import { TwitchIrcClient } from './irc.js';

const RECENT_TTL_MS = 90_000;
const RECENT_MAX = 400;
const IDLE_MS = 45_000;

function pruneRecent(session, now = Date.now()) {
  while (session.recent.length) {
    const oldest = session.recent[0];
    if (session.recent.length <= RECENT_MAX && now - oldest.ts <= RECENT_TTL_MS) break;
    session.recent.shift();
    if (oldest.id) session.byId.delete(oldest.id);
  }
}

function remember(session, event) {
  pruneRecent(session);
  session.recent.push(event);
  if (event.id) session.byId.set(event.id, event);
}

function markDeleted(session, predicate, reason) {
  const touched = [];
  for (const event of session.recent) {
    if (event.type !== 'message' || event.deleted) continue;
    if (!predicate(event)) continue;
    event.deleted = true;
    event.deleteReason = reason;
    touched.push(event);
  }
  return touched;
}

export class ChannelHub {
  constructor({ log = console } = {}) {
    this.log = log;
    this.sessions = new Map();
  }

  getOrCreate(channel) {
    let session = this.sessions.get(channel);
    if (session) return session;

    session = {
      channel,
      clients: new Set(),
      recent: [],
      byId: new Map(),
      roomState: null,
      idleTimer: null,
      irc: null,
    };

    session.irc = new TwitchIrcClient({
      channel,
      log: this.log,
      shouldStayConnected: () => session.clients.size > 0,
      onEvent: (event) => this.#handleIrcEvent(session, event),
      onStatus: (status) => this.#broadcast(session, { type: 'status', ...status }),
    });

    this.sessions.set(channel, session);
    this.log.info?.(`[hub] created session for #${channel}`);
    return session;
  }

  addClient(channel, socket) {
    const session = this.getOrCreate(channel);
    this.#clearIdle(session);
    session.clients.add(socket);
    pruneRecent(session);
    this.#send(socket, {
      type: 'hello',
      channel,
      history: session.recent,
      roomState: session.roomState,
    });
    session.irc.ensureConnected();
    this.log.info?.(`[hub] dock joined #${channel} (${session.clients.size} clients)`);
  }

  removeClient(channel, socket) {
    const session = this.sessions.get(channel);
    if (!session) return;
    session.clients.delete(socket);
    this.log.info?.(`[hub] dock left #${channel} (${session.clients.size} clients)`);
    if (session.clients.size === 0) this.#scheduleIdle(session);
  }

  listActive() {
    return [...this.sessions.values()]
      .map((session) => ({
        channel: session.channel,
        clients: session.clients.size,
        live: Boolean(session.irc?.joined),
      }))
      .sort((a, b) => a.channel.localeCompare(b.channel));
  }

  shutdown() {
    for (const session of this.sessions.values()) {
      this.#clearIdle(session);
      session.irc.disconnect();
    }
    this.sessions.clear();
  }

  #handleIrcEvent(session, event) {
    if (event.type === 'message' || event.type === 'notice') {
      remember(session, { ...event });
      this.#broadcast(session, event);
      return;
    }

    if (event.type === 'room_state') {
      session.roomState = { ...(session.roomState || {}), ...event };
      this.#broadcast(session, session.roomState);
      return;
    }

    if (event.type === 'delete_msg') {
      if (event.id) {
        const existing = session.byId.get(event.id);
        if (existing) {
          existing.deleted = true;
          existing.deleteReason = 'deleted';
        }
      }
      this.#broadcast(session, event);
      return;
    }

    if (event.type === 'clear_user') {
      markDeleted(
        session,
        (msg) =>
          (event.userId && msg.userId === event.userId) ||
          (event.username && (msg.login === event.username || msg.username.toLowerCase() === event.username)),
        event.timeout ? 'timeout' : 'banned',
      );
      this.#broadcast(session, event);
      return;
    }

    if (event.type === 'clear_chat') {
      markDeleted(session, () => true, 'cleared');
      this.#broadcast(session, event);
    }
  }

  #broadcast(session, payload) {
    const data = JSON.stringify(payload);
    for (const client of session.clients) {
      if (client.readyState === 1) client.send(data);
    }
  }

  #send(socket, payload) {
    if (socket.readyState === 1) socket.send(JSON.stringify(payload));
  }

  #scheduleIdle(session) {
    this.#clearIdle(session);
    session.idleTimer = setTimeout(() => {
      if (session.clients.size > 0) return;
      this.log.info?.(`[hub] idle cleanup #${session.channel}`);
      session.irc.disconnect();
      this.sessions.delete(session.channel);
    }, IDLE_MS);
  }

  #clearIdle(session) {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  }
}
