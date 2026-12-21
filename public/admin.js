(() => {
  const copy = document.getElementById('admin-copy');
  const error = document.getElementById('admin-error');
  const login = document.getElementById('admin-login');
  const form = document.getElementById('admin-open');
  const active = document.getElementById('admin-active');
  const list = document.getElementById('admin-channel-list');

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  async function api(path) {
    const res = await fetch(path, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function openChannel(channel, delay = '10') {
    const loginName = String(channel || '').trim().replace(/^#/, '').toLowerCase();
    if (!loginName) return;
    location.href = '/' + encodeURIComponent(loginName) + '?delay=' + encodeURIComponent(delay);
  }

  async function loadActive() {
    const data = await api('/api/channels');
    list.replaceChildren();
    for (const item of data.channels || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = `#${item.channel} · ${item.clients} dock${item.clients === 1 ? '' : 's'}`;
      btn.addEventListener('click', () => openChannel(item.channel));
      list.appendChild(btn);
    }
    if (!data.channels?.length) list.textContent = 'No channels are open right now.';
    show(active);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    openChannel(data.get('channel'), data.get('delay') || '10');
  });

  async function boot() {
    try {
      const cfg = await api('/api/config');
      if (!cfg.configured) {
        copy.textContent = 'This server is missing Twitch app credentials.';
        return;
      }
    } catch { /* continue */ }

    try {
      const session = await api('/api/me');
      copy.textContent = `Signed in as ${session.user.displayName || session.user.login}. Open any channel chat.`;
      show(form);
      await loadActive();
    } catch (err) {
      if (err.status === 401) {
        show(login);
        return;
      }
      error.textContent = err.message;
      show(error);
    }
  }

  boot();
})();
