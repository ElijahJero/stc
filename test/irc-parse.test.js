import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBadges,
  parseClearChat,
  parseClearMsg,
  parseEmotes,
  parseIrcLine,
  parsePrivmsg,
  unescapeTagValue,
} from '../src/irc-parse.js';

test('unescapes IRCv3 tag values', () => {
  assert.equal(unescapeTagValue('hello\\sworld\\:still'), 'hello world;still');
});

test('parses emote ranges including repeats', () => {
  const emotes = parseEmotes('25:0-4,12-16/1902:6-10');
  assert.deepEqual(emotes, [
    { id: '25', ranges: [{ start: 0, end: 4 }, { start: 12, end: 16 }] },
    { id: '1902', ranges: [{ start: 6, end: 10 }] },
  ]);
});

test('parses PRIVMSG tags, badges, and replies', () => {
  const line =
    '@badge-info=;badges=moderator/1,subscriber/12;color=#1E90FF;display-name=ModPerson;emotes=25:0-4;id=abc-123;reply-parent-msg-id=parent-1;reply-parent-display-name=Viewer;reply-parent-msg-body=hello\\sthere;tmi-sent-ts=1642696567751;user-id=42 :modperson!modperson@modperson.tmi.twitch.tv PRIVMSG #channel :Kappa keepo';
  const parsed = parseIrcLine(line);
  const msg = parsePrivmsg(parsed);
  assert.equal(msg.id, 'abc-123');
  assert.equal(msg.userId, '42');
  assert.equal(msg.username, 'ModPerson');
  assert.equal(msg.login, 'modperson');
  assert.equal(msg.color, '#1E90FF');
  assert.deepEqual(msg.badges, { moderator: '1', subscriber: '12' });
  assert.deepEqual(msg.emotes, [{ id: '25', ranges: [{ start: 0, end: 4 }] }]);
  assert.equal(msg.reply.displayName, 'Viewer');
  assert.equal(msg.reply.text, 'hello there');
});

test('parses CLEARMSG target id', () => {
  const parsed = parseIrcLine(
    '@login=foo;target-msg-id=94e6c7ff-bf98-4faa-af5d-7ad633a158a9;tmi-sent-ts=1642720582342 :tmi.twitch.tv CLEARMSG #bar :what a great day',
  );
  const event = parseClearMsg(parsed);
  assert.equal(event.type, 'delete_msg');
  assert.equal(event.id, '94e6c7ff-bf98-4faa-af5d-7ad633a158a9');
});

test('parses CLEARCHAT timeout and full chat clear', () => {
  const timeout = parseClearChat(
    parseIrcLine(
      '@ban-duration=350;room-id=12345678;target-user-id=87654321;tmi-sent-ts=1642719320727 :tmi.twitch.tv CLEARCHAT #dallas :ronni',
    ),
  );
  assert.equal(timeout.type, 'clear_user');
  assert.equal(timeout.userId, '87654321');
  assert.equal(timeout.username, 'ronni');
  assert.equal(timeout.timeout, true);

  const cleared = parseClearChat(
    parseIrcLine('@room-id=12345678;tmi-sent-ts=1642715695392 :tmi.twitch.tv CLEARCHAT #dallas'),
  );
  assert.equal(cleared.type, 'clear_chat');
  assert.equal(cleared.userId, '');
  assert.equal(cleared.username, '');
});

test('parses badge maps', () => {
  assert.deepEqual(parseBadges('broadcaster/1,premium/1'), {
    broadcaster: '1',
    premium: '1',
  });
});
