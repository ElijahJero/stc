import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ChannelHub } from './channels.js';
import { loadConfig } from './config.js';
import { SessionStore } from './session.js';
import { HelixClient } from './helix.js';
import { AuthService } from './auth.js';
import { handleApi } from './api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const config = loadConfig();
const CHANNEL_RE = /^[a-z0-9_]{1,25}$/;
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const hub = new ChannelHub({ log: console });
const store = new SessionStore({ dataDir: config.dataDir, secret: config.sessionSecret });
const helix = new HelixClient({
  clientId: config.clientId,
  getAppAccessToken: () => auth.getAppAccessToken(),
});
const auth = new AuthService({ config, store, helix });

function normalizeChannel(raw) {
  if (!raw) return '';
  let value = decodeURIComponent(raw).trim().toLowerCase();
  if (value.startsWith('#')) value = value.slice(1);
  return CHANNEL_RE.test(value) ? value : '';
}

function send(res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'Content-Length': payload.length,
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function sendFile(res, filePath, cache) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      send(res, 404, 'not found', { 'Content-Type': 'text/plain; charset=utf-8' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    send(res, 200, data, {
      'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': cache,
    });
  });
}

function servePublic(res, urlPath) {
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, 'forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }
  sendFile(res, filePath, 'no-cache');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (await handleApi(req, res, { url, config, auth, helix, hub })) return;
  } catch (err) {
    send(res, 500, JSON.stringify({ error: err.message || 'server error' }), {
      'Content-Type': 'application/json; charset=utf-8',
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'method not allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }

  if (pathname === '/health') {
    send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    sendFile(res, path.join(PUBLIC_DIR, 'landing.html'), 'no-cache');
    return;
  }

  if (
    pathname === '/app.js' ||
    pathname === '/styles.css' ||
    pathname === '/favicon.svg' ||
    pathname === '/admin.js'
  ) {
    servePublic(res, pathname);
    return;
  }

  if (pathname === '/admin/console' || pathname === '/channels') {
    sendFile(res, path.join(PUBLIC_DIR, 'admin.html'), 'no-cache');
    return;
  }

  const channel = normalizeChannel(pathname.slice(1).split('/')[0]);
  if (channel && pathname.split('/').filter(Boolean).length === 1) {
    sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'no-cache');
    return;
  }

  send(res, 404, 'not found', { 'Content-Type': 'text/plain; charset=utf-8' });
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  const channel = normalizeChannel(url.searchParams.get('channel') || '');
  if (!channel) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  const session = await auth.getSession(req);
  if (!session) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, channel);
  });
});

wss.on('connection', (ws, _req, channel) => {
  ws.isAlive = true;
  ws.channel = channel;
  hub.addClient(channel, ws);

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('close', () => {
    hub.removeClient(channel, ws);
  });

  ws.on('error', () => {
    hub.removeClient(channel, ws);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      ws.terminate();
    }
  }
}, 25_000);

server.listen(config.port, config.host, () => {
  console.log(`Spoiler Twitch Chat listening on http://${config.host}:${config.port}`);
  if (!config.configured) {
    console.warn('TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set; sign-in is disabled.');
  }
});

function shutdown() {
  clearInterval(heartbeat);
  hub.shutdown();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
