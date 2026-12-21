import WebSocket from 'ws';
import {
  channelFromParam,
  parseClearChat,
  parseClearMsg,
  parseIrcLine,
  parsePrivmsg,
  parseRoomState,
  parseUserNotice,
  splitIrcPayload,
} from './irc-parse.js';

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';
const MAX_BACKOFF_MS = 30_000;

function randomNick() {
  return `justinfan${Math.floor(10000 + Math.random() * 80000)}`;
}

function backoffMs(attempt) {
  const exp = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 5));
  const jitter = Math.floor(Math.random() * 400);
  return exp + jitter;
}

export class TwitchIrcClient {
  constructor({ channel, onEvent, onStatus, shouldStayConnected, log = console }) {
    this.channel = channel;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.shouldStayConnected = shouldStayConnected;
    this.log = log;
    this.ws = null;
    this.attempt = 0;
    this.reconnectTimer = null;
    this.closed = false;
    this.joined = false;
  }

  ensureConnected() {
    this.closed = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.#connect();
  }

  disconnect() {
    this.closed = true;
    this.#clearReconnect();
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(`PART #${this.channel}`);
        }
        this.ws.close();
      } catch {
        // ignore close races
      }
    }
    this.ws = null;
    this.joined = false;
  }

  #connect() {
    this.#clearReconnect();
    this.joined = false;
    this.onStatus?.({ state: 'connecting', channel: this.channel });

    const ws = new WebSocket(IRC_URL);
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      const nick = randomNick();
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK ${nick}`);
      ws.send(`JOIN #${this.channel}`);
      this.log.info?.(`[irc] connected as ${nick}, joining #${this.channel}`);
    });

    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      for (const line of splitIrcPayload(data)) {
        this.#handleLine(line);
      }
    });

    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.joined = false;
      this.onStatus?.({ state: 'disconnected', channel: this.channel });
      this.#scheduleReconnect();
    });

    ws.on('error', (err) => {
      this.log.warn?.(`[irc] #${this.channel} socket error: ${err.message}`);
    });
  }

  #handleLine(line) {
    const parsed = parseIrcLine(line);
    if (!parsed) return;

    if (parsed.command === 'PING') {
      const payload = parsed.trailing || parsed.params[0] || 'tmi.twitch.tv';
      this.ws?.send(`PONG :${payload}`);
      return;
    }

    if (parsed.command === 'RECONNECT') {
      this.log.info?.(`[irc] #${this.channel} received RECONNECT`);
      this.ws?.close();
      return;
    }

    if (parsed.command === 'JOIN' && channelFromParam(parsed.params[0]) === this.channel) {
      this.joined = true;
      this.onStatus?.({ state: 'connected', channel: this.channel });
      return;
    }

    if (parsed.command === 'PRIVMSG') {
      const channel = channelFromParam(parsed.params[0]);
      if (channel !== this.channel) return;
      this.onEvent?.(parsePrivmsg(parsed));
      return;
    }

    if (parsed.command === 'CLEARMSG') {
      const channel = channelFromParam(parsed.params[0]);
      if (channel !== this.channel) return;
      const event = parseClearMsg(parsed);
      if (event.id) this.onEvent?.(event);
      return;
    }

    if (parsed.command === 'CLEARCHAT') {
      const channel = channelFromParam(parsed.params[0]);
      if (channel !== this.channel) return;
      this.onEvent?.(parseClearChat(parsed));
      return;
    }

    if (parsed.command === 'USERNOTICE') {
      const channel = channelFromParam(parsed.params[0]);
      if (channel !== this.channel) return;
      this.onEvent?.(parseUserNotice(parsed));
      return;
    }

    if (parsed.command === 'ROOMSTATE') {
      const channel = channelFromParam(parsed.params[0]);
      if (channel !== this.channel) return;
      this.onEvent?.(parseRoomState(parsed));
      return;
    }

    if (parsed.command === 'NOTICE') {
      this.log.info?.(`[irc] #${this.channel} NOTICE: ${parsed.trailing || ''}`);
    }
  }

  #scheduleReconnect() {
    if (this.closed || !this.shouldStayConnected()) return;
    this.#clearReconnect();
    const wait = backoffMs(this.attempt++);
    this.log.info?.(`[irc] #${this.channel} reconnecting in ${wait}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed && this.shouldStayConnected()) this.#connect();
    }, wait);
  }

  #clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
