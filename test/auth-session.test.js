import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeOAuthState, createOAuthState, readOAuthState, buildAuthorizeUrl, safeReturnTo } from '../src/auth.js';
import {
  SessionStore,
  parseCookies,
  signSessionId,
  verifySessionCookie,
} from '../src/session.js';
import { mapHelixError } from '../src/helix.js';
import { parseIrcLine, parseRoomState, parseUserNotice } from '../src/irc-parse.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('signs and verifies session cookies', () => {
  const signed = signSessionId('abc123', 'secret');
  assert.equal(verifySessionCookie(signed, 'secret'), 'abc123');
  assert.equal(verifySessionCookie(signed, 'other'), '');
  assert.equal(verifySessionCookie('tampered.sig', 'secret'), '');
});

test('parses cookie headers', () => {
  assert.deepEqual(parseCookies('stc_sid=hello; theme=dark'), {
    stc_sid: 'hello',
    theme: 'dark',
  });
});

test('creates and consumes OAuth state once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stc-'));
  const store = new SessionStore({ dataDir: dir, secret: 'secret' });
  const state = createOAuthState('secret', '/sodapoppin');
  store.putState(state, { returnTo: '/sodapoppin' });
  assert.equal(readOAuthState('secret', state).returnTo, '/sodapoppin');
  assert.equal(readOAuthState('other', state), null);
  assert.equal(consumeOAuthState(store, state).returnTo, '/sodapoppin');
  assert.equal(consumeOAuthState(store, state), null);
  assert.match(buildAuthorizeUrl({
    clientId: 'cid',
    redirectUri: 'https://stc.example/auth/callback',
    state: 'xyz',
  }), /state=xyz/);
});

test('rejects open redirects in return paths', () => {
  assert.equal(safeReturnTo('/sodapoppin?delay=10'), '/sodapoppin?delay=10');
  assert.equal(safeReturnTo('https://evil.example'), '/');
  assert.equal(safeReturnTo('//evil.example'), '/');
});

test('maps Helix errors', () => {
  assert.deepEqual(mapHelixError(401, { message: 'Invalid OAuth token' }), {
    status: 401,
    error: 'Invalid OAuth token',
  });
});

test('parses USERNOTICE and ROOMSTATE', () => {
  const notice = parseUserNotice(parseIrcLine(
    '@badge-info=;badges=staff/1;color=#FF4500;display-name=TwitchDev;emotes=;id=notice-1;login=twitchdev;msg-id=sub;system-msg=TwitchDev\\ssubscribed!;tmi-sent-ts=1507246572675;user-id=141981764 :tmi.twitch.tv USERNOTICE #twitch :Great stream',
  ));
  assert.equal(notice.type, 'notice');
  assert.equal(notice.msgId, 'sub');
  assert.equal(notice.systemMsg, 'TwitchDev subscribed!');
  assert.equal(notice.text, 'Great stream');

  const room = parseRoomState(parseIrcLine(
    '@emote-only=0;followers-only=10;r9k=0;room-id=123;slow=5;subs-only=1 :tmi.twitch.tv ROOMSTATE #twitch',
  ));
  assert.equal(room.type, 'room_state');
  assert.equal(room.followersOnly, 10);
  assert.equal(room.slow, 5);
  assert.equal(room.subsOnly, true);
});
