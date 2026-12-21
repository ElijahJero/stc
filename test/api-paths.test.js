import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function waitForListen(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 8000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}`));
    });
  });
}

function wsUnauthorized(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(
        'GET /ws?channel=sodapoppin HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('\r\n\r\n')) {
        socket.end();
        resolve(data);
      }
    });
    socket.on('error', reject);
  });
}

test('serves health, login page, and rejects unsigned API/WS access', async (t) => {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stc-api-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      PUBLIC_URL: `http://127.0.0.1:${port}`,
      TWITCH_CLIENT_ID: '',
      TWITCH_CLIENT_SECRET: '',
      SESSION_SECRET: 'test-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    child.kill();
  });
  await waitForListen(child);

  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');

  const config = await fetch(`http://127.0.0.1:${port}/api/config`);
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), {
    configured: false,
    publicUrl: `http://127.0.0.1:${port}`,
    redirectUri: `http://127.0.0.1:${port}/auth/callback`,
  });

  const me = await fetch(`http://127.0.0.1:${port}/api/me`);
  assert.equal(me.status, 401);

  const page = await fetch(`http://127.0.0.1:${port}/sodapoppin?delay=10`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Sign in to chat/);
  assert.doesNotMatch(html, /access_token|refresh_token|TWITCH_CLIENT_SECRET/);

  const appJs = await fetch(`http://127.0.0.1:${port}/app.js`);
  const js = await appJs.text();
  assert.doesNotMatch(js, /access_token|refresh_token|client_secret\s*[:=]/);

  const adminPage = await fetch(`http://127.0.0.1:${port}/admin/console`);
  assert.equal(adminPage.status, 200);
  assert.match(await adminPage.text(), /Open any chat/);

  const adminApi = await fetch(`http://127.0.0.1:${port}/api/admin/channels`);
  assert.equal(adminApi.status, 503);

  const device = await fetch(`http://127.0.0.1:${port}/auth/device`, { method: 'POST' });
  assert.equal(device.status, 503);

  const upgrade = await wsUnauthorized(port);
  assert.match(upgrade, /401 Unauthorized/);
});
