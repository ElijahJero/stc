(() => {
  const MAX_MESSAGES = 250;
  const NEAR_BOTTOM_PX = 48;
  const FALLBACK_COLORS = [
    '#FF0000', '#0000FF', '#008000', '#B22222', '#FF7F50',
    '#9ACD32', '#FF4500', '#2E8B57', '#DAA520', '#D2691E',
    '#5F9EA0', '#1E90FF', '#FF69B4', '#8A2BE2', '#00FF7F',
  ];
  const MOD_BADGES = new Set(['broadcaster', 'moderator', 'lead_moderator']);
  const VIP_BADGES = new Set(['vip']);

  const loginView = document.getElementById('login-view');
  const appView = document.getElementById('app-view');
  const chatEl = document.getElementById('chat');
  const jumpEl = document.getElementById('jump');
  const channelLabel = document.getElementById('channel-label');
  const delayPill = document.getElementById('delay-pill');
  const statusPill = document.getElementById('status-pill');
  const statusDot = document.getElementById('status-dot');
  const modeChips = document.getElementById('mode-chips');
  const pinBar = document.getElementById('pin-bar');
  const pinText = document.getElementById('pin-text');
  const unpinBtn = document.getElementById('unpin-btn');
  const replyBar = document.getElementById('reply-bar');
  const replyLabel = document.getElementById('reply-label');
  const composer = document.getElementById('composer');
  const composerInput = document.getElementById('composer-input');
  const emoteGrid = document.getElementById('emote-grid');
  const emoteSearch = document.getElementById('emote-search');

  const params = new URLSearchParams(location.search);
  const channel = decodeURIComponent(location.pathname.replace(/^\//, '').split('/')[0] || '')
    .replace(/^#/, '')
    .toLowerCase();

  const settings = {
    delay: clampDelay(params.get('delay')),
    spoiler: params.get('delay') !== '0' && localStorage.getItem('stc.spoiler') !== '0',
    theme: params.get('theme') === 'compact' || localStorage.getItem('stc.theme') === 'compact' ? 'compact' : 'dark',
    bypass: String(params.get('bypass') || localStorage.getItem('stc.bypass') || ''),
    bypassMods: localStorage.getItem('stc.bypassMods') !== '0',
    bypassVips: localStorage.getItem('stc.bypassVips') !== '0',
  };
  if (params.get('delay') === '0') settings.spoiler = false;

  const messages = new Map();
  const badgeCatalog = { global: {}, channel: {} };
  let me = null;
  let channelInfo = null;
  let emotes = [];
  let emoteMap = new Map();
  let stickToBottom = true;
  let socket = null;
  let reconnectAttempt = 0;
  let reconnectTimer = 0;
  let countdownTimer = 0;
  let pinTimer = 0;
  let closedByPage = false;
  let replyTo = null;
  let currentPin = null;
  let devicePollTimer = 0;

  function clampDelay(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 10;
    return Math.min(60, Math.max(0, Math.round(n)));
  }

  function bypassSet() {
    return new Set(
      settings.bypass.split(',').map((name) => name.trim().replace(/^#/, '').toLowerCase()).filter(Boolean),
    );
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  function applyTheme() {
    document.body.classList.toggle('compact', settings.theme === 'compact');
    const delay = settings.spoiler ? settings.delay : 0;
    delayPill.textContent = delay === 0 ? 'no delay' : `${delay}s shield`;
  }

  function setStatus(state, label) {
    statusPill.textContent = label;
    statusDot.classList.toggle('on', state === 'connected');
    statusDot.classList.toggle('warn', state === 'connecting' || state === 'reconnecting');
  }

  function colorFor(name, color) {
    if (color) return color;
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) hash = name.charCodeAt(i) + ((hash << 5) - hash);
    return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length];
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatFollowDuration(minutes) {
    const value = Number(minutes) || 0;
    if (value <= 0) return '';
    if (value % 10080 === 0) return `${value / 10080}w`;
    if (value % 1440 === 0) return `${value / 1440}d`;
    if (value % 60 === 0) return `${value / 60}h`;
    return `${value}m`;
  }

  function followersChip(minutes) {
    const duration = formatFollowDuration(minutes);
    return duration ? `Followers for ${duration}` : 'Followers only';
  }

  function badgeEntries(badges) {
    if (!badges) return [];
    if (typeof badges === 'string') {
      return badges.split(',').filter(Boolean).map((part) => {
        const [name, version] = part.split('/');
        return [name, version || '1'];
      });
    }
    return Object.entries(badges);
  }

  function badgeImage(name, version) {
    return badgeCatalog.channel?.[name]?.[version]?.image
      || badgeCatalog.global?.[name]?.[version]?.image
      || badgeCatalog.channel?.[name]?.['1']?.image
      || badgeCatalog.global?.[name]?.['1']?.image
      || '';
  }

  function hasBadge(badges, names) {
    return badgeEntries(badges).some(([name]) => names.has(name));
  }

  function isBypassUser(msg) {
    if (settings.bypassMods && (hasBadge(msg.badges, MOD_BADGES) || msg.mod)) return true;
    if (settings.bypassVips && hasBadge(msg.badges, VIP_BADGES)) return true;
    const bypass = bypassSet();
    return bypass.has(String(msg.login || '').toLowerCase()) || bypass.has(String(msg.username || '').toLowerCase());
  }

  function nearBottom() {
    return chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight <= NEAR_BOTTOM_PX;
  }

  function scrollToBottom() {
    chatEl.scrollTop = chatEl.scrollHeight;
    stickToBottom = true;
    hide(jumpEl);
  }

  function maybeScroll() {
    if (stickToBottom) scrollToBottom();
    else show(jumpEl);
  }

  function renderBadges(badges) {
    const wrap = document.createElement('span');
    wrap.className = 'badges';
    for (const [name, version] of badgeEntries(badges)) {
      const src = badgeImage(name, version);
      if (src) {
        const img = document.createElement('img');
        img.className = 'badge-img';
        img.src = src;
        img.alt = `${name} ${version}`;
        img.title = img.alt;
        wrap.appendChild(img);
      } else {
        const pill = document.createElement('span');
        pill.className = 'badge';
        pill.title = `${name} ${version}`;
        pill.textContent = '◆';
        wrap.appendChild(pill);
      }
    }
    return wrap;
  }

  function appendThirdPartyText(frag, text) {
    const parts = String(text || '').split(/(\s+)/);
    for (const part of parts) {
      const emote = emoteMap.get(part);
      if (emote) {
        const img = document.createElement('img');
        img.className = 'emote';
        img.alt = part;
        img.title = part;
        img.src = emote.images?.url_2x || emote.images?.url_1x || '';
        frag.appendChild(img);
      } else if (part) {
        frag.appendChild(document.createTextNode(part));
      }
    }
  }

  function renderBody(text, emoteList) {
    const frag = document.createDocumentFragment();
    const ranges = [];
    for (const emote of emoteList || []) {
      for (const range of emote.ranges || []) ranges.push({ id: emote.id, start: range.start, end: range.end });
    }
    ranges.sort((a, b) => a.start - b.start);
    let cursor = 0;
    for (const range of ranges) {
      if (range.start < cursor || range.end >= text.length) continue;
      if (range.start > cursor) appendThirdPartyText(frag, text.slice(cursor, range.start));
      const img = document.createElement('img');
      img.className = 'emote';
      img.alt = text.slice(range.start, range.end + 1);
      img.title = img.alt;
      img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(range.id)}/default/dark/2.0`;
      frag.appendChild(img);
      cursor = range.end + 1;
    }
    if (cursor < text.length) appendThirdPartyText(frag, text.slice(cursor));
    if (!frag.childNodes.length) frag.appendChild(document.createTextNode(text));
    return frag;
  }

  function placeholderFor(reason) {
    if (reason === 'timeout' || reason === 'banned') return '[timed out]';
    return '[message deleted]';
  }

  function applyHiddenState(entry) {
    entry.el.classList.remove('revealing', 'peek', 'shielded');
    entry.el.classList.add(entry.reason === 'timeout' || entry.reason === 'banned' ? 'timedout' : 'deleted');
    entry.bodyEl.replaceChildren(document.createTextNode(placeholderFor(entry.reason)));
    if (entry.spoilerEl) entry.spoilerEl.remove();
    entry.spoilerEl = null;
    entry.revealed = true;
    entry.shielded = false;
    syncReplyVisibility(entry);
    syncDependentReplies(entry.id);
  }

  function reveal(entry, animate) {
    if (!entry.shielded || entry.deleted) return;
    entry.shielded = false;
    entry.revealed = true;
    entry.el.classList.remove('shielded', 'peek');
    syncReplyVisibility(entry);
    syncDependentReplies(entry.id);
    if (!entry.spoilerEl) return;
    if (animate) {
      entry.el.classList.add('revealing');
      const spoiler = entry.spoilerEl;
      window.setTimeout(() => {
        spoiler.remove();
        entry.el.classList.remove('revealing');
        if (entry.spoilerEl === spoiler) entry.spoilerEl = null;
        maybeScroll();
      }, 180);
    } else {
      entry.spoilerEl.remove();
      entry.spoilerEl = null;
    }
  }

  function attachSpoiler(entry) {
    const spoiler = document.createElement('button');
    spoiler.type = 'button';
    spoiler.className = 'spoiler';
    spoiler.title = 'Click to peek';
    const count = document.createElement('span');
    count.className = 'count';
    spoiler.appendChild(count);
    spoiler.addEventListener('click', () => {
      if (!entry.shielded || entry.deleted) return;
      entry.peeked = !entry.peeked;
      entry.el.classList.toggle('peek', entry.peeked);
      syncReplyVisibility(entry);
    });
    entry.wrapEl.appendChild(spoiler);
    entry.spoilerEl = spoiler;
    entry.countEl = count;
    updateCountdown(entry);
  }

  function updateCountdown(entry) {
    if (!entry.shielded || !entry.countEl) return;
    const remain = Math.max(0, Math.ceil((entry.revealAt - Date.now()) / 1000));
    entry.countEl.textContent = remain > 0 ? String(remain) : '';
    if (remain <= 0) {
      if (entry.deleted) applyHiddenState(entry);
      else reveal(entry, true);
    }
  }

  function openUserCard(msg) {
    document.getElementById('user-card-name').textContent = msg.username || msg.login;
    const actions = document.getElementById('user-card-actions');
    actions.replaceChildren();
    const add = (label, fn, danger = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = danger ? 'btn danger' : 'btn';
      btn.textContent = label;
      btn.addEventListener('click', fn);
      actions.appendChild(btn);
    };
    add('Reply', () => setReply(msg));
    if (channelInfo?.canModerate) {
      add('Timeout 10m', () => moderateBan(msg.userId, 600));
      add('Ban', () => moderateBan(msg.userId), true);
      add('Unban / untimeout', () => moderateUnban(msg.userId));
      if (msg.id) add('Delete message', () => deleteMessage(msg.id), true);
      if (msg.id) add('Pin message', () => pinMessage(msg.id));
    }
    show(document.getElementById('user-card'));
  }

  function renderMessage(msg, { historical = false } = {}) {
    if (!msg?.id || messages.has(msg.id)) return;
    const el = document.createElement('article');
    el.className = 'msg';
    el.dataset.id = msg.id;
    if (msg.action) el.classList.add('action');

    let replyEl = null;
    if (msg.reply?.displayName || msg.reply?.text) {
      replyEl = document.createElement('div');
      replyEl.className = 'reply';
      replyEl.textContent = `Replying to ${msg.reply.displayName || msg.reply.login || 'chat'}: ${msg.reply.text || ''}`.trim();
    }

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = formatTime(msg.ts || Date.now());
    el.appendChild(time);
    el.appendChild(renderBadges(msg.badges));

    const user = document.createElement('span');
    user.className = 'user';
    user.style.color = colorFor(msg.username || msg.login || 'user', msg.color);
    user.textContent = msg.username || msg.login || 'user';
    user.addEventListener('click', () => openUserCard(msg));
    el.appendChild(user);

    if (msg.bits) {
      const bits = document.createElement('span');
      bits.className = 'bits';
      bits.textContent = `${msg.bits} bits`;
      el.appendChild(bits);
    }

    if (!msg.action) {
      const colon = document.createElement('span');
      colon.className = 'colon';
      colon.textContent = ':';
      el.appendChild(colon);
    } else {
      el.appendChild(document.createTextNode(' '));
    }

    const wrap = document.createElement('span');
    wrap.className = 'body-wrap';
    if (replyEl) wrap.appendChild(replyEl);
    const body = document.createElement('span');
    body.className = 'body';
    body.appendChild(renderBody(msg.text || '', msg.emotes || []));
    wrap.appendChild(body);
    el.appendChild(wrap);

    const delaySec = settings.spoiler ? settings.delay : 0;
    const bypassNow = isBypassUser(msg) || delaySec === 0;
    const ageMs = Date.now() - (msg.ts || Date.now());
    const alreadyExpired = historical && ageMs >= delaySec * 1000;
    const entry = {
      id: msg.id,
      userId: msg.userId || '',
      login: String(msg.login || '').toLowerCase(),
      username: String(msg.username || '').toLowerCase(),
      ts: msg.ts || Date.now(),
      bypass: bypassNow,
      badges: msg.badges,
      mod: Boolean(msg.mod),
      replyToId: msg.reply?.id || '',
      replyEl,
      el, wrapEl: wrap, bodyEl: body,
      spoilerEl: null, countEl: null,
      shielded: false, revealed: false, peeked: false,
      deleted: Boolean(msg.deleted),
      reason: msg.deleteReason || '',
      revealAt: (msg.ts || Date.now()) + delaySec * 1000,
    };
    messages.set(msg.id, entry);
    chatEl.appendChild(el);
    while (chatEl.children.length > MAX_MESSAGES) {
      const first = chatEl.firstElementChild;
      if (!first) break;
      messages.delete(first.dataset.id);
      first.remove();
    }

    if (entry.deleted) applyHiddenState(entry);
    else if (!bypassNow && !alreadyExpired) {
      entry.shielded = true;
      el.classList.add('shielded');
      attachSpoiler(entry);
    } else entry.revealed = true;
    syncReplyVisibility(entry);
    maybeScroll();
  }

  function syncReplyVisibility(entry) {
    if (!entry?.replyEl) return;
    const parent = entry.replyToId ? messages.get(entry.replyToId) : null;
    const hideReply = Boolean(entry.shielded || parent?.shielded);
    entry.replyEl.classList.toggle('hidden-spoiler', hideReply && !entry.el.classList.contains('peek'));
  }

  function syncDependentReplies(parentId) {
    for (const entry of messages.values()) {
      if (entry.replyToId === parentId) syncReplyVisibility(entry);
    }
  }

  function renderNotice(notice) {
    const el = document.createElement('article');
    el.className = 'msg notice';
    el.textContent = [notice.systemMsg, notice.text].filter(Boolean).join(' — ') || 'Channel event';
    chatEl.appendChild(el);
    maybeScroll();
  }

  function markDeletedById(id, reason) {
    const entry = messages.get(id);
    if (!entry) return;
    entry.deleted = true;
    entry.reason = reason || 'deleted';
    applyHiddenState(entry);
  }

  function markDeletedByUser({ userId, username, timeout }) {
    const reason = timeout ? 'timeout' : 'banned';
    const needle = String(username || '').toLowerCase();
    for (const entry of messages.values()) {
      if ((userId && entry.userId === userId) || (needle && (entry.login === needle || entry.username === needle))) {
        entry.deleted = true;
        entry.reason = reason;
        applyHiddenState(entry);
      }
    }
  }

  function markChatCleared() {
    for (const entry of messages.values()) {
      entry.deleted = true;
      entry.reason = 'cleared';
      applyHiddenState(entry);
    }
  }

  function renderRoomState(state) {
    if (!state) return;
    const chips = [];
    if (state.emoteOnly) chips.push('emote only');
    if (state.followersOnly >= 0) chips.push(followersChip(state.followersOnly));
    if (state.subsOnly) chips.push('subs only');
    if (state.slow > 0) chips.push(`slow ${state.slow}s`);
    if (state.r9k) chips.push('unique');
    modeChips.replaceChildren(...chips.map((text) => {
      const span = document.createElement('span');
      span.textContent = text;
      return span;
    }));
  }

  function handleEvent(event) {
    if (!event || !event.type) return;
    if (event.type === 'hello') {
      renderRoomState(event.roomState);
      for (const item of event.history || []) {
        if (item.type === 'message') renderMessage(item, { historical: true });
        if (item.type === 'notice') renderNotice(item);
      }
      return;
    }
    if (event.type === 'status') {
      if (event.state === 'connected') setStatus('connected', 'live');
      else if (event.state === 'connecting') setStatus('connecting', 'joining');
      else setStatus('reconnecting', 'irc reconnecting');
      return;
    }
    if (event.type === 'message') return renderMessage(event);
    if (event.type === 'notice') return renderNotice(event);
    if (event.type === 'room_state') return renderRoomState(event);
    if (event.type === 'delete_msg') return markDeletedById(event.id, 'deleted');
    if (event.type === 'clear_user') return markDeletedByUser(event);
    if (event.type === 'clear_chat') return markChatCleared();
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = 0;
    }
  }

  function connect() {
    clearReconnect();
    if (socket) {
      socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch { /* ignore */ }
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    setStatus(reconnectAttempt ? 'reconnecting' : 'connecting', reconnectAttempt ? 'reconnecting' : 'connecting');
    socket = new WebSocket(`${proto}//${location.host}/ws?channel=${encodeURIComponent(channel)}`);
    socket.addEventListener('open', () => {
      reconnectAttempt = 0;
      setStatus('connected', 'live');
    });
    socket.addEventListener('message', (ev) => {
      try { handleEvent(JSON.parse(ev.data)); } catch { /* ignore */ }
    });
    socket.addEventListener('close', () => {
      if (closedByPage) return;
      setStatus('reconnecting', 'reconnecting');
      const wait = Math.min(15000, 500 * 2 ** Math.min(reconnectAttempt, 5)) + Math.floor(Math.random() * 350);
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(connect, wait);
    });
  }

  function setReply(msg) {
    replyTo = msg;
    replyLabel.textContent = `Replying to ${msg.username || msg.login}`;
    show(replyBar);
    composerInput.focus();
    hide(document.getElementById('user-card'));
  }

  function clearReply() {
    replyTo = null;
    hide(replyBar);
  }

  async function sendMessage(event) {
    event.preventDefault();
    const message = composerInput.value.trim();
    if (!message) return;
    try {
      await api('/api/chat/send', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          message,
          replyParentMessageId: replyTo?.id || undefined,
        }),
      });
      composerInput.value = '';
      clearReply();
    } catch (err) {
      setStatus('reconnecting', err.message);
    }
  }

  async function loadPins() {
    try {
      const data = await api(`/api/chat/pins?channel=${encodeURIComponent(channel)}`);
      currentPin = data.pin;
      if (!currentPin) {
        hide(pinBar);
        return;
      }
      pinText.textContent = `${currentPin.sender_user_name || currentPin.sender_user_login}: ${currentPin.message?.text || ''}`;
      show(pinBar);
      unpinBtn.classList.toggle('hidden', !channelInfo?.canModerate);
    } catch {
      hide(pinBar);
    }
  }

  async function pinMessage(messageId) {
    await api('/api/chat/pins', { method: 'PUT', body: JSON.stringify({ channel, messageId }) });
    await loadPins();
  }

  async function deleteMessage(messageId) {
    await api('/api/moderation/messages', { method: 'DELETE', body: JSON.stringify({ channel, messageId }) });
  }

  async function moderateBan(userId, duration) {
    await api('/api/moderation/ban', { method: 'POST', body: JSON.stringify({ channel, userId, duration }) });
  }

  async function moderateUnban(userId) {
    await api('/api/moderation/ban', { method: 'DELETE', body: JSON.stringify({ channel, userId }) });
  }

  function renderEmotes(filter = '') {
    const needle = filter.trim().toLowerCase();
    emoteGrid.replaceChildren();
    const groups = [];
    const byGroup = new Map();
    for (const emote of emotes) {
      if (needle && !emote.name.toLowerCase().includes(needle)) continue;
      const group = emote.group || 'Emotes';
      if (!byGroup.has(group)) {
        byGroup.set(group, []);
        groups.push(group);
      }
      byGroup.get(group).push(emote);
    }
    for (const group of groups) {
      const section = document.createElement('section');
      section.className = 'emote-section';
      const heading = document.createElement('h3');
      heading.textContent = group;
      const grid = document.createElement('div');
      grid.className = 'emote-grid';
      for (const emote of byGroup.get(group)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.title = emote.name;
        const img = document.createElement('img');
        img.src = emote.images?.url_2x || emote.images?.url_1x || `https://static-cdn.jtvnw.net/emoticons/v2/${emote.id}/default/dark/2.0`;
        img.alt = emote.name;
        btn.appendChild(img);
        btn.addEventListener('click', () => {
          composerInput.value = `${composerInput.value}${composerInput.value && !composerInput.value.endsWith(' ') ? ' ' : ''}${emote.name} `;
          composerInput.focus();
        });
        grid.appendChild(btn);
      }
      section.append(heading, grid);
      emoteGrid.appendChild(section);
    }
  }

  async function loadChatters() {
    const list = document.getElementById('chatters-list');
    list.textContent = 'Loading…';
    try {
      const data = await api(`/api/chatters?channel=${encodeURIComponent(channel)}`);
      list.replaceChildren();
      for (const chatter of data.chatters || []) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'btn';
        row.textContent = chatter.user_name || chatter.user_login;
        row.addEventListener('click', () => openUserCard({
          username: chatter.user_name,
          login: chatter.user_login,
          userId: chatter.user_id,
        }));
        list.appendChild(row);
      }
      if (!data.chatters?.length) list.textContent = 'No chatters available.';
    } catch (err) {
      list.textContent = err.message;
    }
  }

  async function loadModSettings() {
    const box = document.getElementById('mod-settings');
    box.textContent = 'Loading…';
    try {
      const data = await api(`/api/chat/settings?channel=${encodeURIComponent(channel)}`);
      const s = data.settings || {};
      box.replaceChildren();
      const toggles = [
        ['emote_mode', 'Emote only', s.emote_mode],
        ['follower_mode', 'Followers only', s.follower_mode],
        ['subscriber_mode', 'Subscribers only', s.subscriber_mode],
        ['slow_mode', 'Slow mode', s.slow_mode],
        ['unique_chat_mode', 'Unique chat', s.unique_chat_mode],
      ];
      for (const [key, label, value] of toggles) {
        const row = document.createElement('label');
        row.className = 'check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = Boolean(value);
        input.addEventListener('change', async () => {
          await api('/api/chat/settings', {
            method: 'PATCH',
            body: JSON.stringify({ channel, settings: { [key]: input.checked } }),
          });
        });
        row.append(input, document.createTextNode(label));
        box.appendChild(row);
      }
    } catch (err) {
      box.textContent = err.message;
    }
  }

  function fillSettingsForm() {
    document.getElementById('spoiler-enabled').checked = settings.spoiler;
    document.getElementById('spoiler-delay').value = String(settings.delay);
    document.getElementById('spoiler-bypass').value = settings.bypass;
    document.getElementById('bypass-mods').checked = settings.bypassMods;
    document.getElementById('bypass-vips').checked = settings.bypassVips;
    document.getElementById('theme-compact').checked = settings.theme === 'compact';
  }

  function persistSettings() {
    settings.spoiler = document.getElementById('spoiler-enabled').checked;
    settings.delay = clampDelay(document.getElementById('spoiler-delay').value);
    settings.bypass = document.getElementById('spoiler-bypass').value;
    settings.bypassMods = document.getElementById('bypass-mods').checked;
    settings.bypassVips = document.getElementById('bypass-vips').checked;
    settings.theme = document.getElementById('theme-compact').checked ? 'compact' : 'dark';
    localStorage.setItem('stc.spoiler', settings.spoiler ? '1' : '0');
    localStorage.setItem('stc.theme', settings.theme);
    localStorage.setItem('stc.bypass', settings.bypass);
    localStorage.setItem('stc.bypassMods', settings.bypassMods ? '1' : '0');
    localStorage.setItem('stc.bypassVips', settings.bypassVips ? '1' : '0');
    reapplySpoilers();
  }

  function reapplySpoilers() {
    applyTheme();
    const delaySec = settings.spoiler ? settings.delay : 0;
    for (const entry of messages.values()) {
      if (entry.deleted) continue;
      entry.bypass = isBypassUser(entry);
      entry.revealAt = (entry.ts || Date.now()) + delaySec * 1000;
      const shouldShield = delaySec > 0 && !entry.bypass && Date.now() < entry.revealAt;
      if (!shouldShield) {
        if (entry.shielded) reveal(entry, false);
        else entry.revealed = true;
        continue;
      }
      if (entry.shielded) {
        updateCountdown(entry);
        syncReplyVisibility(entry);
        continue;
      }
      entry.shielded = true;
      entry.revealed = false;
      entry.peeked = false;
      entry.el.classList.add('shielded');
      entry.el.classList.remove('peek', 'revealing');
      attachSpoiler(entry);
      syncReplyVisibility(entry);
    }
  }

  async function startDeviceLogin() {
    const box = document.getElementById('device-box');
    const error = document.getElementById('login-error');
    hide(error);
    try {
      const data = await api('/auth/device', { method: 'POST', body: '{}' });
      document.getElementById('device-code').textContent = data.userCode;
      show(box);
      const poll = async () => {
        try {
          const result = await api('/auth/device/poll', {
            method: 'POST',
            body: JSON.stringify({ pollId: data.pollId }),
          });
          if (result.status === 'complete') {
            location.reload();
            return;
          }
          document.getElementById('device-status').textContent = 'Waiting for authorization…';
          devicePollTimer = window.setTimeout(poll, (result.interval || data.interval || 5) * 1000);
        } catch (err) {
          error.textContent = err.message;
          show(error);
        }
      };
      poll();
    } catch (err) {
      error.textContent = err.message;
      show(error);
    }
  }

  async function bootChat() {
    hide(loginView);
    show(appView);
    applyTheme();
    document.title = `#${channel} · Spoiler Chat`;
    channelLabel.textContent = `#${channelInfo.displayName || channel}`;
    document.getElementById('user-btn').textContent = me.displayName || me.login;
    document.getElementById('mods-btn').classList.toggle('hidden', !channelInfo.canModerate);
    document.getElementById('chatters-btn').classList.toggle('hidden', !channelInfo.canModerate);
    document.getElementById('login-redirect').href = `/auth/twitch?return=${encodeURIComponent(location.pathname + location.search)}`;

    try {
      const badges = await api(`/api/badges?channel=${encodeURIComponent(channel)}`);
      badgeCatalog.global = badges.global || {};
      badgeCatalog.channel = badges.channel || {};
    } catch { /* fallback pills */ }

    try {
      const data = await api(`/api/emotes?channel=${encodeURIComponent(channel)}`);
      const third = data.thirdParty || {};
      const seen = new Set();
      emotes = [
        ...(data.channel || []),
        ...(third.seventvChannel || []),
        ...(third.bttvChannel || []),
        ...(third.ffzChannel || []),
        ...(data.user || []),
        ...(data.global || []),
        ...(third.seventvGlobal || []),
        ...(third.bttvGlobal || []),
        ...(third.ffzGlobal || []),
      ].filter((emote) => {
        const key = `${emote.provider || 'twitch'}:${emote.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      emoteMap = new Map();
      for (const emote of emotes) {
        if (emote.provider && emote.provider !== 'twitch' && !emoteMap.has(emote.name)) {
          emoteMap.set(emote.name, emote);
        }
      }
      renderEmotes();
    } catch { /* picker stays empty */ }

    connect();
    loadPins();
    pinTimer = window.setInterval(loadPins, 15000);
    countdownTimer = window.setInterval(() => {
      for (const entry of messages.values()) updateCountdown(entry);
    }, 200);
    scrollToBottom();
  }

  async function boot() {
    document.getElementById('login-redirect').href = `/auth/twitch?return=${encodeURIComponent(location.pathname + location.search)}`;
    try {
      const cfg = await api('/api/config');
      if (!cfg.configured) {
        show(loginView);
        document.getElementById('login-copy').textContent = 'This server is missing TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.';
        document.getElementById('login-redirect').classList.add('hidden');
        document.getElementById('login-device').classList.add('hidden');
        return;
      }
    } catch { /* continue */ }

    try {
      const session = await api('/api/me');
      me = session.user;
      channelInfo = await api(`/api/channel?channel=${encodeURIComponent(channel)}`);
      await bootChat();
    } catch (err) {
      show(loginView);
      hide(appView);
      if (err.status !== 401) {
        const error = document.getElementById('login-error');
        error.textContent = err.message;
        show(error);
      }
    }
  }

  chatEl.addEventListener('scroll', () => {
    stickToBottom = nearBottom();
    jumpEl.classList.toggle('hidden', stickToBottom);
  });
  jumpEl.addEventListener('click', () => scrollToBottom());
  composer.addEventListener('submit', sendMessage);
  document.getElementById('reply-cancel').addEventListener('click', clearReply);
  document.getElementById('emote-btn').addEventListener('click', () => show(document.getElementById('emote-panel')));
  document.getElementById('settings-btn').addEventListener('click', () => {
    fillSettingsForm();
    show(document.getElementById('settings-panel'));
  });
  document.getElementById('mods-btn').addEventListener('click', () => {
    show(document.getElementById('mod-panel'));
    loadModSettings();
  });
  document.getElementById('chatters-btn').addEventListener('click', () => {
    show(document.getElementById('chatters-panel'));
    loadChatters();
  });
  document.getElementById('user-btn').addEventListener('click', () => {
    fillSettingsForm();
    show(document.getElementById('settings-panel'));
  });
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: '{}' });
    location.reload();
  });
  document.getElementById('clear-chat-btn').addEventListener('click', async () => {
    await api('/api/moderation/messages', { method: 'DELETE', body: JSON.stringify({ channel }) });
  });
  unpinBtn.addEventListener('click', async () => {
    if (!currentPin?.message_id) return;
    await api('/api/chat/pins', { method: 'DELETE', body: JSON.stringify({ channel, messageId: currentPin.message_id }) });
    await loadPins();
  });
  document.getElementById('admin-switch').addEventListener('submit', (event) => {
    event.preventDefault();
    const next = document.getElementById('admin-channel').value.trim().replace(/^#/, '').toLowerCase();
    if (!next) return;
    location.href = '/' + encodeURIComponent(next) + location.search;
  });
  document.getElementById('login-device').addEventListener('click', startDeviceLogin);
  emoteSearch.addEventListener('input', () => renderEmotes(emoteSearch.value));
  for (const id of ['spoiler-enabled', 'spoiler-delay', 'spoiler-bypass', 'bypass-mods', 'bypass-vips', 'theme-compact']) {
    document.getElementById(id).addEventListener('change', persistSettings);
  }
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => hide(document.getElementById(btn.dataset.close)));
  });

  window.addEventListener('beforeunload', () => {
    closedByPage = true;
    clearReconnect();
    if (countdownTimer) clearInterval(countdownTimer);
    if (pinTimer) clearInterval(pinTimer);
    if (devicePollTimer) clearTimeout(devicePollTimer);
    if (socket) try { socket.close(); } catch { /* ignore */ }
  });

  if (!channel) {
    show(loginView);
    document.getElementById('login-copy').textContent = 'Missing channel name.';
    return;
  }
  boot();
})();
