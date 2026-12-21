const TAG_UNESCAPE = {
  ':': ';',
  s: ' ',
  '\\': '\\',
  r: '\r',
  n: '\n',
};

export function unescapeTagValue(value) {
  if (!value) return '';
  return value.replace(/\\(.)/g, (_, ch) => (ch in TAG_UNESCAPE ? TAG_UNESCAPE[ch] : ch));
}

export function parseTags(raw) {
  const tags = {};
  if (!raw) return tags;
  for (const part of raw.split(';')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) {
      tags[part] = '';
    } else {
      tags[part.slice(0, eq)] = unescapeTagValue(part.slice(eq + 1));
    }
  }
  return tags;
}

export function parseBadges(raw) {
  const badges = {};
  if (!raw) return badges;
  for (const part of raw.split(',')) {
    if (!part) continue;
    const slash = part.indexOf('/');
    if (slash === -1) {
      badges[part] = '1';
    } else {
      badges[part.slice(0, slash)] = part.slice(slash + 1) || '1';
    }
  }
  return badges;
}

export function parseEmotes(raw) {
  if (!raw) return [];
  const emotes = [];
  for (const group of raw.split('/')) {
    if (!group) continue;
    const colon = group.indexOf(':');
    if (colon === -1) continue;
    const id = group.slice(0, colon);
    const ranges = [];
    for (const range of group.slice(colon + 1).split(',')) {
      const dash = range.indexOf('-');
      if (dash === -1) continue;
      const start = Number(range.slice(0, dash));
      const end = Number(range.slice(dash + 1));
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) continue;
      ranges.push({ start, end });
    }
    if (id && ranges.length) emotes.push({ id, ranges });
  }
  return emotes;
}

export function parseIrcLine(line) {
  if (!line) return null;
  let rest = line;
  let tags = {};
  let prefix = '';

  if (rest.startsWith('@')) {
    const space = rest.indexOf(' ');
    if (space === -1) return null;
    tags = parseTags(rest.slice(1, space));
    rest = rest.slice(space + 1);
  }

  if (rest.startsWith(':')) {
    const space = rest.indexOf(' ');
    if (space === -1) return null;
    prefix = rest.slice(1, space);
    rest = rest.slice(space + 1);
  }

  let trailing = null;
  const trailAt = rest.indexOf(' :');
  if (trailAt !== -1) {
    trailing = rest.slice(trailAt + 2);
    rest = rest.slice(0, trailAt);
  }

  const parts = rest.split(' ').filter(Boolean);
  if (!parts.length) return null;
  const command = parts[0].toUpperCase();
  const params = parts.slice(1);
  if (trailing !== null) params.push(trailing);

  return { tags, prefix, command, params, trailing, raw: line };
}

export function nickFromPrefix(prefix) {
  if (!prefix) return '';
  const bang = prefix.indexOf('!');
  return (bang === -1 ? prefix : prefix.slice(0, bang)).toLowerCase();
}

export function channelFromParam(param) {
  if (!param) return '';
  return param.replace(/^#/, '').toLowerCase();
}

export function parsePrivmsg(parsed) {
  const tags = parsed.tags || {};
  let text = parsed.trailing ?? parsed.params[1] ?? '';
  let action = false;

  if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
    action = true;
    text = text.slice(8, -1);
  }

  const login = nickFromPrefix(parsed.prefix);
  const displayName = tags['display-name'] || login;
  const ts = Number(tags['tmi-sent-ts']) || Date.now();

  const reply = tags['reply-parent-msg-id']
    ? {
        id: tags['reply-parent-msg-id'],
        userId: tags['reply-parent-user-id'] || '',
        login: tags['reply-parent-user-login'] || '',
        displayName: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || '',
        text: tags['reply-parent-msg-body'] || '',
      }
    : null;

  return {
    type: 'message',
    id: tags.id || `${login}-${ts}-${Math.random().toString(36).slice(2, 8)}`,
    userId: tags['user-id'] || '',
    username: displayName,
    login,
    color: tags.color || '',
    badges: parseBadges(tags.badges),
    badgesRaw: tags.badges || '',
    emotes: parseEmotes(tags.emotes),
    text,
    ts,
    action,
    reply,
    bits: tags.bits ? Number(tags.bits) : 0,
    mod: tags.mod === '1',
  };
}

export function parseClearMsg(parsed) {
  const tags = parsed.tags || {};
  return {
    type: 'delete_msg',
    id: tags['target-msg-id'] || '',
    login: (tags.login || '').toLowerCase(),
    text: parsed.trailing ?? '',
    ts: Number(tags['tmi-sent-ts']) || Date.now(),
  };
}

export function parseClearChat(parsed) {
  const tags = parsed.tags || {};
  const username = (parsed.trailing || '').toLowerCase();
  const userId = tags['target-user-id'] || '';
  const banDuration = tags['ban-duration'] ? Number(tags['ban-duration']) : null;
  const chatClear = !username && !userId;

  return {
    type: chatClear ? 'clear_chat' : 'clear_user',
    userId,
    username,
    banDuration,
    timeout: Boolean(banDuration),
    ts: Number(tags['tmi-sent-ts']) || Date.now(),
  };
}

export function parseUserNotice(parsed) {
  const tags = parsed.tags || {};
  const login = (tags.login || nickFromPrefix(parsed.prefix) || '').toLowerCase();
  return {
    type: 'notice',
    id: tags.id || `notice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    msgId: tags['msg-id'] || '',
    systemMsg: tags['system-msg'] || '',
    text: parsed.trailing || '',
    login,
    username: tags['display-name'] || login,
    userId: tags['user-id'] || '',
    color: tags.color || '',
    badges: parseBadges(tags.badges),
    badgesRaw: tags.badges || '',
    emotes: parseEmotes(tags.emotes),
    ts: Number(tags['tmi-sent-ts']) || Date.now(),
  };
}

export function parseRoomState(parsed) {
  const tags = parsed.tags || {};
  return {
    type: 'room_state',
    roomId: tags['room-id'] || '',
    emoteOnly: tags['emote-only'] === '1',
    followersOnly: tags['followers-only'] === undefined ? -1 : Number(tags['followers-only']),
    slow: tags.slow === undefined ? 0 : Number(tags.slow),
    subsOnly: tags['subs-only'] === '1',
    r9k: tags.r9k === '1',
    ts: Date.now(),
  };
}

export function splitIrcPayload(payload) {
  return String(payload)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
}
