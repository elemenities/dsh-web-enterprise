// M27.C Temporary Chat surface (frozen lifecycle: docs/verification/M27.md).
// temporaryUI(call) -> { enable, reset }; `call` tags HTTP errors with .status.
// No self-enable, storage, durable fallback, or markup: textContent only.
const HASH = '#temporary';
const NOTICE = 'Up to 20 seconds. No saved history, memory, downloads or exports. '
  + 'Disconnecting does not stop the room. Reload to rejoin with this login before expiry. '
  + 'This preview uses a local model. External providers may retain data.';
const node = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
export function temporaryUI(call) {
  const dialog = document.getElementById('room');
  const entry = document.getElementById('temporary');
  const el = (tag, text, id, attrs) => {
    const n = node(tag, null, text);
    if (id) n.id = id;
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    return n;
  };
  const button = (text, id, type) => { const b = el('button', text, id); b.type = type || 'button'; return b; };
  const status = el('p', undefined, 'temp-status', { role: 'status' });
  const feed = el('div', undefined, 'temp-feed', { role: 'log', 'aria-live': 'polite' });
  const form = el('form', undefined, 'temp-form', { autocomplete: 'off' });
  const input = el('textarea', undefined, 'temp-message', { rows: 2, autocomplete: 'off', 'aria-label': 'Temporary message',
    maxlength: 4096, spellcheck: 'false', autocapitalize: 'off' });
  const sendBtn = button('Send', 'temp-send', 'submit');
  const stopBtn = button('End temporary chat', 'temp-stop');
  const closeBtn = button('Leave room', 'temp-close');
  sendBtn.className = 'btn btn-primary';
  stopBtn.className = 'btn btn-danger';
  closeBtn.className = 'btn btn-quiet';
  const actions = node('div', 'room-actions');
  actions.append(sendBtn, stopBtn, closeBtn);
  form.append(input, actions);
  dialog.append(el('h2', 'Temporary Chat', 'room-title'), el('p', NOTICE, 'temp-notice'), status, feed, form);
  entry.hidden = true; // default off until the lead authorizes
  let epoch = 0, source = null, timer = 0, lease = 0, roomId = '', busy = false, authorized = false;
  const say = (text, kind) => {
    status.textContent = text || '';
    if (kind) status.dataset.kind = kind; else delete status.dataset.kind;
  };
  const clock = (ms) => (ms ? new Date(ms).toLocaleTimeString() : 'an unknown time');
  const stopTimer = () => { if (timer) { clearTimeout(timer); timer = 0; } };
  const closeEvents = () => { if (source) { source.close(); source = null; } };
  const editable = (on) => {
    input.hidden = !on; input.disabled = !on; sendBtn.hidden = !on;
    sendBtn.disabled = !on || busy;
    if (on) input.focus();
  };
  const wipeView = () => { feed.textContent = ''; input.value = ''; editable(false); };
  const put = (role, text, cls) => {
    const wrap = node('article', `msg msg-${role === 'user' ? 'user' : 'assistant'}${cls || ''}`);
    wrap.append(node('span', 'msg-role', role === 'user' ? 'You' : 'Temporary Chat'));
    const body = node('div', 'msg-body'); body.textContent = text;
    wrap.append(body); feed.append(wrap);
  };
  const render = (snap) => {
    feed.textContent = '';
    for (const m of Array.isArray(snap.messages) ? snap.messages : []) put(m.role, m.text);
    if (snap.draft) put('assistant', snap.draft, ' msg-draft');
    feed.scrollTop = feed.scrollHeight;
  };
  const setHash = (on) => {
    const base = location.href.split('#')[0];
    if (on && location.hash !== HASH) history.replaceState(null, '', base + HASH);
    if (!on && location.hash === HASH) history.replaceState(null, '', base);
  };
  function arm(expiresAt, token) {
    lease = Number(expiresAt) || 0;
    stopTimer();
    if (lease) timer = setTimeout(() => { if (token === epoch) expire(); }, Math.max(0, lease - Date.now()));
  }
  function endView(text, kind) {
    epoch++; busy = false;
    closeEvents(); stopTimer(); roomId = ''; lease = 0; wipeView();
    say(text, kind || 'ended'); stopBtn.hidden = true; closeBtn.hidden = false;
    closeBtn.focus();
  }
  const expire = () => endView(`This temporary chat expired at ${clock(lease)} and was cleared.`, 'ended');
  function teardown(keepHash = false) {
    epoch++; closeEvents(); stopTimer(); roomId = ''; lease = 0; busy = false; wipeView();
    dialog.close();
    if (!keepHash) setHash(false);
    say('');
  }
  function attach(id, token) {
    closeEvents();
    const es = new EventSource(`/api/v1/temporary/${encodeURIComponent(id)}/events`, { withCredentials: true });
    source = es;
    es.onmessage = (ev) => {
      if (source !== es || token !== epoch) return;
      let snap;
      try { snap = JSON.parse(ev.data); } catch { return endView('Invalid room event.', 'error'); }
      if (snap?.status === 'ended') return endView('Temporary Chat ended. This view has been cleared.');
      if (snap?.expiresAt !== lease || !['ready', 'running', 'completed'].includes(snap.status)) {
        return endView('Unexpected room state. This view has been cleared.', 'error');
      }
      if (Date.now() >= lease) return expire();
      render(snap);
      const state = snap.status === 'completed' ? 'Turn finished' : snap.status === 'running' ? 'Thinking…' : 'Connected';
      say(`${state} · Expires at ${clock(lease)}`, snap.status === 'running' ? 'running' : 'ready');
      editable(snap.status !== 'running');
    };
    es.onerror = () => {
      if (source !== es || token !== epoch) return;
      wipeView();
      if (es.readyState === EventSource.CLOSED) return endView('Room unavailable. Reload to check access.');
      say('Disconnected. Rejoining before expiry…', 'disconnected');
    };
  }
  async function join(create) {
    const token = ++epoch;
    closeEvents(); stopTimer(); roomId = ''; busy = true;
    wipeView();
    closeBtn.hidden = false;
    stopBtn.hidden = true;
    if (!dialog.open) dialog.showModal();
    say(create ? 'Opening a temporary room…' : 'Rejoining your temporary room…');
    try {
      const room = create ? await call('POST', '/temporary', {}) : await call('GET', '/temporary');
      if (token !== epoch) return;
      if (!room.id || !Number.isSafeInteger(room.expiresAt) || room.expiresAt <= Date.now()) return expire();
      roomId = room.id;
      stopBtn.hidden = false;
      setHash(true);
      arm(room.expiresAt, token);
      attach(roomId, token);
    } catch (e) {
      if (token !== epoch) return;
      if (e && e.status === 410) endView('This temporary chat expired and was cleared.', 'ended');
      else endView('Temporary chat could not be opened. Nothing was sent or saved.', 'error');
    } finally { if (token === epoch) busy = false; }
  }
  async function sendMessage() {
    if (!roomId || busy || input.disabled || !input.value.trim()) return;
    const token = epoch;
    const text = input.value;
    input.value = '';
    busy = true; sendBtn.disabled = true;
    try {
      await call('POST', `/temporary/${encodeURIComponent(roomId)}/messages`, {
        key: crypto.randomUUID(), text, mode: 'chat', model: 'local',
      });
    } catch (e) {
      if (token !== epoch) return;
      if (e && e.status === 410) { expire(); return; }
      say('Send not confirmed. Rejoin to check the current turn.', 'error');
    } finally { if (token === epoch) { busy = false; sendBtn.disabled = input.disabled; } }
  }
  async function terminate() {
    if (!roomId) { endView('This temporary chat is already closed.', 'ended'); return; }
    const token = epoch;
    stopBtn.hidden = true;
    try { await call('DELETE', `/temporary/${encodeURIComponent(roomId)}`, {}); }
    catch (e) {
      if (token !== epoch) return;
      if (!(e && e.status === 410)) {
        stopBtn.hidden = false;
        say('Ending this room could not be confirmed; leave the room to discard the view.', 'error');
        return;
      }
    }
    if (token !== epoch) return;
    endView('Temporary chat ended; its contents were cleared.', 'ended');
  }
  function reconcileHash() {
    if (!authorized) return;
    if (location.hash === HASH) { if (!roomId && !busy) join(false); return; }
    if (roomId || dialog.hasAttribute('open')) teardown();
  }
  entry.addEventListener('click', () => { if (authorized) join(true); });
  form.addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); teardown(); });
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendMessage(); }
  });
  stopBtn.addEventListener('click', terminate);
  closeBtn.addEventListener('click', () => teardown());
  window.addEventListener('pagehide', () => teardown(true));
  window.addEventListener('pageshow', (e) => { if (e.persisted && location.hash === HASH) reconcileHash(); });
  window.addEventListener('hashchange', reconcileHash);
  window.addEventListener('popstate', reconcileHash);
  function enable(enabled) {
    authorized = !!enabled;
    entry.hidden = entry.disabled = !enabled;
    if (authorized) reconcileHash();
    else if (location.hash === HASH) {
      if (!dialog.open) dialog.showModal();
      endView('Temporary Chat is unavailable. No message was sent.');
    } else reset();
  }
  function reset() {
    authorized = false;
    entry.hidden = entry.disabled = true;
    teardown();
  }
  return { enable, reset };
}


