import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadDotEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

export const SCOPES = [
  'chat:read',
  'chat:edit',
  'user:write:chat',
  'user:read:emotes',
  'moderator:read:chatters',
  'moderator:manage:chat_messages',
  'moderator:manage:banned_users',
  'moderator:read:chat_settings',
  'moderator:manage:chat_settings',
  'moderation:read',
  'channel:read:vips',
];

export function loadConfig(env = process.env) {
  const port = Number(env.PORT) || 3000;
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
  let host = env.HOST || '0.0.0.0';
  if (fs.existsSync('/.dockerenv') && ['127.0.0.1', 'localhost', '::1'].includes(host)) {
    host = '0.0.0.0';
  }
  return {
    port,
    host,
    publicUrl,
    redirectUri: `${publicUrl}/auth/callback`,
    clientId: env.TWITCH_CLIENT_ID || '',
    clientSecret: env.TWITCH_CLIENT_SECRET || '',
    sessionSecret: env.SESSION_SECRET || 'dev-only-change-me',
    dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
    cookieSecure: publicUrl.startsWith('https://'),
    configured: Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET),
  };
}
