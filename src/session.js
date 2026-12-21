import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COOKIE = 'stc_sid';
const STATE_TTL_MS = 10 * 60 * 1000;

function hmac(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

export function signSessionId(id, secret) {
  return `${id}.${hmac(secret, id)}`;
}

export function verifySessionCookie(raw, secret) {
  if (!raw || !raw.includes('.')) return '';
  const idx = raw.lastIndexOf('.');
  const id = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  const expected = hmac(secret, id);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return '';
  return id;
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function sessionCookie(value, { secure = false, maxAge = 60 * 60 * 24 * 30 } = {}) {
  const parts = [
    `${COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie({ secure = false } = {}) {
  return sessionCookie('', { secure, maxAge: 0 });
}

export class SessionStore {
  constructor({ dataDir, secret }) {
    this.dataDir = dataDir;
    this.secret = secret;
    this.file = path.join(dataDir, 'sessions.json');
    this.sessions = new Map();
    this.states = new Map();
    this.devices = new Map();
    this.#load();
  }

  create(data) {
    const id = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(id, { ...data, createdAt: Date.now(), updatedAt: Date.now() });
    this.#save();
    return id;
  }

  get(id) {
    return id ? this.sessions.get(id) || null : null;
  }

  update(id, patch) {
    const current = this.sessions.get(id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: Date.now() };
    this.sessions.set(id, next);
    this.#save();
    return next;
  }

  destroy(id) {
    if (!id) return;
    this.sessions.delete(id);
    this.#save();
  }

  putState(state, payload) {
    this.states.set(state, { ...payload, createdAt: Date.now() });
    this.#pruneStates();
    this.#save();
  }

  takeState(state) {
    this.#pruneStates();
    const value = this.states.get(state) || null;
    if (value) {
      this.states.delete(state);
      this.#save();
    }
    return value;
  }

  putDevice(id, payload) {
    this.devices.set(id, { ...payload, createdAt: Date.now() });
  }

  getDevice(id) {
    return this.devices.get(id) || null;
  }

  deleteDevice(id) {
    this.devices.delete(id);
  }

  readCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    return verifySessionCookie(cookies[COOKIE] || '', this.secret);
  }

  #pruneStates() {
    const now = Date.now();
    for (const [key, value] of this.states) {
      if (now - value.createdAt > STATE_TTL_MS) this.states.delete(key);
    }
  }

  #load() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [id, session] of Object.entries(raw.sessions || {})) {
        this.sessions.set(id, session);
      }
      for (const [id, state] of Object.entries(raw.states || {})) {
        this.states.set(id, state);
      }
    } catch {
      this.sessions = new Map();
    }
  }

  #save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const sessions = Object.fromEntries(this.sessions);
    const states = Object.fromEntries(this.states);
    fs.writeFileSync(this.file, JSON.stringify({ sessions, states }, null, 2));
  }
}
