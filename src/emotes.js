async function readJson(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.json();
}

function sevenTvImage(emote) {
  const host = emote?.data?.host;
  const file = (host?.files || []).find((item) => item.name === '2x.webp' || item.name === '2x.avif')
    || (host?.files || [])[0];
  if (host?.url && file?.name) return `https:${host.url}/${file.name}`.replace('https:https:', 'https:');
  return emote?.id ? `https://cdn.7tv.app/emote/${emote.id}/2x.webp` : '';
}

function normalizeSevenTv(list, group) {
  return (list || []).map((emote) => ({
    id: `7tv:${emote.id}`,
    name: emote.name,
    group,
    provider: '7tv',
    images: { url_2x: sevenTvImage(emote), url_1x: sevenTvImage(emote) },
  })).filter((emote) => emote.name && emote.images.url_2x);
}

function normalizeBttv(list, group) {
  return (list || []).map((emote) => ({
    id: `bttv:${emote.id}`,
    name: emote.code || emote.name,
    group,
    provider: 'bttv',
    images: {
      url_1x: `https://cdn.betterttv.net/emote/${emote.id}/1x`,
      url_2x: `https://cdn.betterttv.net/emote/${emote.id}/2x`,
    },
  })).filter((emote) => emote.name);
}

function normalizeFfz(payload, group) {
  const emotes = [];
  for (const set of Object.values(payload?.sets || {})) {
    for (const emote of set.emoticons || []) {
      const url2 = emote.urls?.['2'] || emote.urls?.['1'] || '';
      const url1 = emote.urls?.['1'] || url2;
      emotes.push({
        id: `ffz:${emote.id}`,
        name: emote.name,
        group,
        provider: 'ffz',
        images: {
          url_1x: url1.startsWith('//') ? `https:${url1}` : url1,
          url_2x: url2.startsWith('//') ? `https:${url2}` : url2,
        },
      });
    }
  }
  return emotes.filter((emote) => emote.name && emote.images.url_2x);
}

export async function fetchThirdPartyEmotes({ channelLogin, channelId }) {
  const [stvGlobal, stvChannel, bttvGlobal, bttvChannel, ffzGlobal, ffzChannel] = await Promise.all([
    readJson('https://7tv.io/v3/emote-sets/global').catch(() => null),
    channelId ? readJson(`https://7tv.io/v3/users/twitch/${encodeURIComponent(channelId)}`).catch(() => null) : null,
    readJson('https://api.betterttv.net/3/cached/emotes/global').catch(() => null),
    channelId ? readJson(`https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(channelId)}`).catch(() => null) : null,
    readJson('https://api.frankerfacez.com/v1/set/global').catch(() => null),
    channelLogin ? readJson(`https://api.frankerfacez.com/v1/room/${encodeURIComponent(channelLogin)}`).catch(() => null) : null,
  ]);

  return {
    seventvChannel: normalizeSevenTv(stvChannel?.emote_set?.emotes, '7TV channel'),
    bttvChannel: normalizeBttv([...(bttvChannel?.channelEmotes || []), ...(bttvChannel?.sharedEmotes || [])], 'BTTV channel'),
    ffzChannel: normalizeFfz(ffzChannel, 'FFZ channel'),
    seventvGlobal: normalizeSevenTv(stvGlobal?.emotes, '7TV global'),
    bttvGlobal: normalizeBttv(bttvGlobal, 'BTTV global'),
    ffzGlobal: normalizeFfz(ffzGlobal, 'FFZ global'),
  };
}
