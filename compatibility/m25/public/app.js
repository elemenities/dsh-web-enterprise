// Stillroom client. Private lab build; no storage of grants or credentials.
import { projectPanel } from './projects.js';
import { temporaryUI } from './temporary.js';
import { contributions } from './contributions.js';
const shell = contributions();
let refreshTimer;
const api = '/api/v1';
const $ = (id) => document.getElementById(id);
const el = $('transcript');
const welcome = $('empty');
let navigation = 0;
let listVersion = 0;
const state = {
  me: null, csrf: null, caps: null,
  project: null, projects: [], mode: 'chat', mine: true,
  currentId: null, snapshot: null, source: null, archived: false,
  list: { items: [], next: null, q: '', archived: false },
  drafts: new Map(), pending: null, busy: false,
};

const temporary = temporaryUI(call);
$('temporary').addEventListener('click', closeNav);

/* ---------- transport ---------- */
async function call(method, path, body) {
  const headers = {};
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers['X-CSRF'] = state.csrf ?? ''; }
  const res = await fetch(api + path, {
    method, headers, credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) { signedOut(); throw new Error('signed out'); }
  if (res.status === 403 || res.status === 503) { denied(); throw new Error('Access unavailable'); }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw Object.assign(new Error(data?.code || 'request_failed'), { code: data?.code, requestId: data?.requestId, status: res.status });
  return data;
}

function banner(text, kind = 'info', action) {
  const b = $('banner');
  b.textContent = '';
  if (!text) { b.hidden = true; return; }
  b.dataset.kind = kind;
  b.append(document.createTextNode(text));
  if (action) {
    const a = document.createElement('a');
    a.href = action.href; a.textContent = action.label; a.className = 'btn btn-quiet';
    b.append(a);
  }
  b.hidden = false;
}

function signedOut() {
  clearPrivateState();
  state.me = state.csrf = null;
  document.body.dataset.view = 'signed-out';
  document.querySelector('.app').setAttribute('aria-hidden', 'true');
}

/* ---------- safe markdown ---------- */
function inline(text, into) {
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) into.append(text.slice(last, m.index));
    const tok = m[0];
    if (m[1]) { const c = document.createElement('code'); c.textContent = tok.slice(1, -1); into.append(c); }
    else if (m[2]) { const s = document.createElement('strong'); s.textContent = tok.slice(2, -2); into.append(s); }
    else if (m[3]) { const s = document.createElement('em'); s.textContent = tok.slice(1, -1); into.append(s); }
    else { const a = document.createElement('a'); a.href = m[5]; a.rel = 'noopener noreferrer'; a.textContent = m[4].slice(1, m[4].indexOf('](')); into.append(a); }
    last = re.lastIndex;
  }
  if (last < text.length) into.append(text.slice(last));
}

function renderMarkdown(text) {
  const root = document.createElement('div');
  const lines = text.split('\n');
  let para = [], fence = null, pre = null;
  const flush = () => {
    if (!para.length) return;
    const p = document.createElement('p');
    inline(para.join('\n'), p);
    root.append(p); para = [];
  };
  for (const line of lines) {
    const f = /^\s*```(\w*)\s*$/.exec(line);
    if (fence === null && f) {
      flush(); fence = f[1]; pre = document.createElement('pre');
      const code = document.createElement('code'); pre.append(code);
    } else if (fence !== null && f) {
      root.append(pre); pre = null; fence = null;
    } else if (fence !== null) {
      pre.firstChild.append((pre.firstChild.textContent ? '\n' : '') + line);
    } else if (!line.trim()) flush();
    else para.push(line);
  }
  if (fence !== null && pre) root.append(pre);
  flush();
  return root;
}

/* ---------- transcript ---------- */
function messageNode(msg, live) {
  const wrap = document.createElement('article');
  wrap.className = `msg msg-${msg.role}`;
  const role = document.createElement('span');
  role.className = 'msg-role';
  role.textContent = msg.role === 'user' ? state.mine ? 'You' : 'Author' : 'Stillroom';
  const body = document.createElement('div');
  body.className = 'msg-body';
  if (msg.role === 'user') body.textContent = msg.text;
  else body.append(renderMarkdown(msg.text || ''));
  wrap.append(role, body);
  if (live) {
    const s = document.createElement('span');
    s.className = 'msg-status';
    s.textContent = state.snapshot?.status === 'running' ? 'Thinking…' : '';
    if (s.textContent) wrap.append(s);
  }
  return wrap;
}

function renderSnapshot(snap) {
  state.snapshot = snap;
  const inner = $('transcript-inner');
  inner.textContent = '';
  const msgs = snap.messages;
  if (!msgs.length && !snap.draft) {
    inner.append(welcome);
  } else {
    for (const m of msgs) inner.append(messageNode(m));
    if (snap.draft) inner.append(messageNode({ role: 'assistant', text: snap.draft }, true));
  }
  const running = snap.status === 'running';
  $('stop').hidden = !running || !state.mine;
  $('send').hidden = running;
  renderMode();
  if (snap.pending || snap.tool) {
    if (state.mode !== 'standard' || (snap.pending && !['question', 'approval'].includes(snap.pending.kind)) ||
        !shell.render('note', snap)) {
      denied();
      return;
    }
  } else renderInteraction(snap);
  if (snap.status === 'aborted') banner('Stopped. You can send another message.');
  if (snap.status === 'failed') banner('This turn could not be verified. Start a new chat.', 'error');
  refreshComposer();
  el.scrollTop = el.scrollHeight;
}

/* ---------- events ---------- */
function closeEvents() {
  if (state.source) { state.source.close(); state.source = null; }
}

function openEvents(id) {
  closeEvents();
  const es = new EventSource(`${api}/conversations/${id}/events`, { withCredentials: true });
  state.source = es;
  es.onmessage = (ev) => {
    if (state.source !== es || state.currentId !== id) return;
    let snap; try { snap = JSON.parse(ev.data); } catch { return; }
    if (snap.status === 'denied') { denied(); return; }
    renderSnapshot(snap);
    if (snap.status !== 'running') {
      closeEvents();
      refreshHistory();
      if (state.project && snap.tool === 'approved') renderPanel();
      if (document.activeElement === document.body) $('message').focus();
    }
  };
  es.onopen = () => { if (state.source === es) banner(''); };
  es.onerror = () => {
    if (state.source !== es) return;
    if (es.readyState === EventSource.CLOSED) denied();
    else banner('Connection lost. Reconnecting…');
  };
}

/* ---------- denied ---------- */
function clearPrivateState() {
  clearInterval(refreshTimer);
  shell.reset();
  temporary.reset();
  closeEvents();
  navigation++; listVersion++;
  state.list = { items: [], next: null, q: '', archived: false };
  state.drafts.clear(); state.caps = state.pending = null;
  state.project = null; state.projects = []; state.mode = 'chat'; state.mine = true;
  $('projects').hidden = true; $('scope').replaceChildren(); $('member-id').textContent = '';
  $('new-project').close(); $('project-title').value = '';
  renderPanel();
  state.currentId = null; state.snapshot = null; state.busy = false;
  $('message').value = $('search').value = '';
  $('chat-title').textContent = 'Personal chat';
  $('model').replaceChildren();
  for (const name of ['model', 'mode', 'search-region', 'archive-toggle', 'composer', 'new-chat']) $(name).hidden = true;
  $('history-list').textContent = ''; $('history-empty').hidden = true; $('load-more').hidden = true;
  renderSnapshot({ messages: [], cursor: 0, attempt: '', revision: 0, draft: '', status: 'denied' });
}

function denied() {
  clearPrivateState();
  banner('This session no longer has access. Sign in again to continue.', 'error', { href: `${api}/login`, label: 'Sign in' });
}

/* ---------- history list ---------- */
async function loadHistory(reset = true) {
  if (!state.caps || (!state.project && !state.caps.modes.length) || (!state.caps.search && state.list.q)) return;
  const version = ++listVersion;
  const p = new URLSearchParams();
  if (state.project) p.set('project', state.project.id);
  if (state.list.q) p.set('q', state.list.q);
  if (state.list.archived) p.set('archived', 'true');
  if (!reset && state.list.next) p.set('cursor', state.list.next);
  let page;
  try { page = await call('GET', `/conversations?${p}`); }
  catch (e) {
    if (version === listVersion) {
      if (e.status === 404 && state.project) denied();
      else banner(e.message, 'error');
    }
    return;
  }
  if (version !== listVersion) return;
  if (reset) { state.list.items = page.items; state.list.next = page.next; }
  else { state.list.items.push(...page.items); state.list.next = page.next; }
  renderList();
}

function refreshHistory() { loadHistory(true); }

function renderList() {
  const ul = $('history-list');
  ul.textContent = '';
  for (const item of state.list.items) {
    if (!simple() || item.mode !== 'standard') ul.append(historyRow(item));
  }
  $('history-empty').hidden = !!ul.childElementCount;
  $('load-more').hidden = !state.list.next;
}

function historyRow(item) {
  const li = document.createElement('li');
  li.className = 'convo' + (item.id === state.currentId ? ' active' : '');
  const open = document.createElement('button');
  open.type = 'button'; open.className = 'convo-select';
  open.textContent = (item.mode === 'standard' ? 'Agent · ' : '') + (item.title || 'Untitled');
  open.setAttribute('aria-current', item.id === state.currentId ? 'true' : 'false');
  open.addEventListener('click', () => openConversation(item));
  const tools = document.createElement('span');
  tools.className = 'convo-tools';
  tools.append(
    iconBtn('Rename', 'M4 20h4L18 10a2.4 2.4 0 0 0-4-4L4 16v4Z', () => startRename(li, open, item)),
    item.archived
      ? iconBtn('Unarchive', 'M12 19V5M5 12l7 7 7-7', () => setArchived(item, false))
      : iconBtn('Archive', 'M12 5v14M5 12l7-7 7 7', () => setArchived(item, true)),
    iconBtn('Delete', 'M5 7h14M10 7V5h4v2m-6 0 .8 12h6.4L16 7', () => removeConversation(item)),
  );
  if (!state.caps.update || item.mine === false) { tools.firstChild.remove(); tools.firstChild.remove(); }
  if (!state.caps.delete || item.mine === false) tools.lastChild.remove();
  li.append(open, tools);
  return li;
}

function iconBtn(label, path, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn btn-icon'; b.setAttribute('aria-label', label); b.title = label;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '15'); svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path); svg.append(p); b.append(svg);
  b.addEventListener('click', onClick);
  return b;
}

function startRename(li, btn, item) {
  const input = document.createElement('input');
  input.className = 'convo-rename'; input.value = item.title || '';
  input.setAttribute('aria-label', 'Rename chat');
  li.replaceChild(input, btn);
  input.focus(); input.select();
  const commit = async (save) => {
    if (!li.contains(input)) return;
    const title = input.value.trim();
    li.replaceChild(btn, input);
    if (save && title && title !== item.title) {
      try { await call('PATCH', `/conversations/${item.id}`, { title }); }
      catch (e) { banner(e.message, 'error'); return; }
      refreshHistory();
      if (item.id === state.currentId) $('chat-title').textContent = title;
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(true); }
    if (e.key === 'Escape') commit(false);
  });
  input.addEventListener('blur', () => commit(true));
}

async function setArchived(item, archived) {
  try { await call('PATCH', `/conversations/${item.id}`, { archived }); }
  catch (e) { banner(e.message, 'error'); return; }
  if (item.id === state.currentId) newChat();
  refreshHistory();
}

async function removeConversation(item) {
  if (!confirm('Remove this chat from your history? Stored files are not erased.')) return;
  try { await call('DELETE', `/conversations/${item.id}`, {}); }
  catch (e) { banner(e.message, 'error'); return; }
  if (item.id === state.currentId) newChat();
  state.drafts.delete(item.id);
  refreshHistory();
}

/* ---------- conversations ---------- */
function saveDraft() {
  if (state.currentId === null) return;
  if ($('message').value) state.drafts.set(state.currentId, $('message').value);
  else state.drafts.delete(state.currentId);
}

async function openConversation({ id, title, archived, mode = 'chat', mine = true }) {
  if (state.busy) return;
  const version = ++navigation;
  saveDraft();
  closeEvents();
  state.busy = true;
  state.currentId = id;
  state.mine = mine;
  state.mode = mode;
  state.archived = archived;
  state.pending = null;
  $('message').value = '';
  renderSnapshot({ messages: [], draft: '', status: 'loading' });
  $('chat-title').textContent = title || 'Chat';
  banner('');
  let snap;
  banner('Loading conversation…');
  try { snap = await call('GET', `/conversations/${id}/history`); }
  catch (e) { if (version === navigation) { state.busy = false; newChat(); banner('Could not load this chat.', 'error'); } return; }
  if (version !== navigation) return;
  state.busy = false;
  banner('');
  if (snap.status === 'denied') { denied(); return; }
  $('message').value = state.drafts.get(id) ?? '';
  autosize();
  renderSnapshot(snap);
  renderList();
  if (snap.status === 'running') openEvents(id);
  closeNav();
  $('message').focus();
}

/* ---------- explicit scope and mode ---------- */
const modeLabel = mode => mode === 'standard' ? 'Agent' : 'Chat';
const simple = () => state.caps?.preferences?.simple && state.caps.personalChat;
const modes = () => state.project?.modes ?? (simple() ? ['chat'] : state.caps?.modes ?? []);

function renderMode() {
  const locked = !!state.currentId;
  const selector = $('choose-mode');
  selector.hidden = locked || modes().length < 2;
  if (!selector.hidden) {
    selector.replaceChildren(...modes().map(m => new Option(modeLabel(m), m)));
    selector.value = state.mode;
  } else selector.replaceChildren();
  $('mode').hidden = !state.caps || !selector.hidden || (!locked && !modes().length);
  $('mode').textContent = modeLabel(state.mode) + (locked ? ' · Locked' : '');
  welcome.querySelector('p').textContent = state.project && !modes().length ? 'This project is read-only.' :
    state.mode === 'standard' ? 'Agent can format text with your approval. Try “note: My idea”.' :
    state.project ? 'Start a shared Chat. Chat cannot read or change project files.' :
    'Start a personal chat. This preview uses a local test model.';
}

function renderPanel() {
  const project = state.project;
  $('project-context').hidden = !project;
  $('project-name').textContent = project ? project.name + (!project.registered ? ' · Unregistered' : project.archived ? ' · Archived' : '') : '';
  $('project-chat').hidden = !project?.modes.length || !state.caps?.create;
  projectPanel({ root: $('project-panel'), project, call, refresh: () => loadProjects(project.id),
    report: message => message === 'not_found' ? denied() : banner(message, 'error') });
}

async function loadProjects(select) {
  const version = navigation;
  const { items } = await call('GET', '/projects');
  if (version !== navigation) return;
  state.projects = items;
  $('scope').replaceChildren(new Option('Personal', ''),
    ...items.map(p => new Option(p.name + (p.archived ? ' · Archived' : ''), p.id)));
  if (select) {
    const project = items.find(p => p.id === select);
    if (!project) return denied();
    startConversation(project);
  }
}

$('choose-mode').addEventListener('change', () => {
  state.mode = $('choose-mode').value;
  state.pending = null;
  renderMode();
  refreshComposer();
});
$('scope').addEventListener('change', () => {
  const id = $('scope').value;
  startConversation(id ? state.projects.find(p => p.id === id) : null);
});
$('project-chat').addEventListener('click', () => startConversation(state.project));
$('create-project').addEventListener('click', () => {
  $('project-title').value = ''; $('create-error').textContent = '';
  $('new-project').showModal();
});
$('cancel-create').addEventListener('click', () => $('new-project').close());
$('create-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const { id } = await call('POST', '/projects', { name: $('project-title').value.trim() });
    if (!$('new-project').open) return;
    await loadProjects(id);
    $('new-project').close();
  } catch (error) { $('create-error').textContent = error.message; }
  finally { submit.disabled = false; }
});

function renderInteraction({ tool, pending, attempt }) {
  $('tool').hidden = !tool;
  $('tool').textContent = tool ? (tool === 'refused' ? 'Tool unavailable' : `Format note · ${tool}`) : '';
  const dialog = $('interaction');
  if (!pending) { dialog.close(); delete dialog.dataset.request; return; }
  if (dialog.dataset.request === pending.request) return;
  dialog.dataset.request = pending.request;
  const question = pending.kind === 'question';
  $('question').textContent = question ? 'Letter case?' : 'Format this note?';
  $('detail').textContent = question ? 'Choose how to format the text in your message.' :
    pending.save ? 'Allow once to format the text and save it as a shared project file.' : 'Allow once to format the text in this chat.';
  $('answer-error').textContent = '';
  const choices = $('choices');
  choices.replaceChildren();
  for (const [value, label] of question ? [['upper', 'Uppercase'], ['lower', 'Lowercase']] : [['deny', 'Decline'], ['allow', 'Allow once']]) {
    const button = document.createElement('button');
    button.className = value === 'allow' ? 'btn btn-primary' : 'btn';
    button.textContent = label;
    button.onclick = async () => {
      for (const child of choices.children) child.disabled = true;
      try {
        await call('POST', `/conversations/${state.currentId}/answer`, { attempt, request: pending.request, kind: pending.kind, value });
      } catch (error) {
        if (dialog.dataset.request !== pending.request) return;
        if (error.status === 404) return denied();
        $('answer-error').textContent = 'Answer not confirmed. Reopen this conversation to check its status.';
        dialog.close();
        banner($('answer-error').textContent, 'error');
      }
    };
    choices.append(button);
  }
  dialog.showModal();
  choices.firstChild.focus();
}
$('interaction').addEventListener('cancel', e => { e.preventDefault(); $('stop').click(); });
$('stop-action').addEventListener('click', () => $('stop').click());

function newChat() {
  if (state.caps?.personalChat && state.caps.create) startConversation(null);
}

function startConversation(project) {
  if (state.busy || !state.caps) return;
  navigation++;
  saveDraft();
  closeEvents();
  state.currentId = null; state.pending = null; state.archived = false;
  state.project = project;
  state.mode = modes()[0] ?? 'chat';
  state.mine = true;
  $('scope').value = project?.id ?? '';
  clearTimeout(searchTimer);
  state.list = { items: [], next: null, q: '', archived: false };
  $('search').value = '';
  $('archive-toggle').setAttribute('aria-pressed', 'false');
  $('archive-toggle').textContent = 'Archived chats';
  renderPanel();
  $('chat-title').textContent = project ? 'New project conversation' : 'New chat';
  banner('');
  renderSnapshot({ messages: [], cursor: 0, attempt: '', revision: 0, draft: '', status: 'completed' });
  $('message').value = '';
  autosize(); renderList(); closeNav(); refreshHistory();
  $('message').focus();
}

async function send() {
  const text = $('message').value.trim();
  if (!text || state.busy || $('message').disabled) return;
  const version = navigation;
  state.busy = true;
  refreshComposer();
  banner('Sending…');
  const body = { key: state.pending?.text === text ? state.pending.key : crypto.randomUUID(), text,
    model: $('model').value, mode: state.mode, ...(state.project && { project: state.project.id }) };
  state.pending = body;
  try {
    const path = state.currentId ? `/conversations/${state.currentId}/messages` : '/conversations';
    const res = await call('POST', path, body);
    if (version !== navigation) return;
    if (!state.currentId) $('chat-title').textContent = text.slice(0, 64);
    state.currentId = res.id;
    state.pending = null;
    state.drafts.delete(res.id);
    $('message').value = ''; autosize();
    banner('');
    renderSnapshot({ messages: [...(state.snapshot?.messages ?? []), { role: 'user', text }], status: 'running', draft: '' });
    openEvents(res.id);
    refreshHistory();
  } catch (e) {
    if (version !== navigation) return;
    if (e.status === 404 && state.project) return denied();
    if (e.code === 'project_closed') { state.archived = true; banner('Project closed. Reopen it from Projects.', 'error'); return; }
    banner(`No confirmation (${e.code ?? 'network'}). Press Send to retry the same message.`, 'error');
  } finally {
    if (version === navigation) {
      state.busy = false;
      refreshComposer();
      if (!$('message').disabled) $('message').focus();
    }
  }
}

/* ---------- composer ---------- */
function refreshComposer() {
  const allowed = state.mine && modes().includes(state.mode) && (state.currentId ? state.caps?.send : state.caps?.create);
  $('scope').disabled = $('choose-mode').disabled = $('project-chat').disabled = $('create-project').disabled = state.busy;
  $('composer').hidden = !allowed;
  $('message').disabled = !allowed || state.busy || state.archived || ['running', 'failed'].includes(state.snapshot?.status);
  $('send').disabled = $('message').disabled || !$('message').value.trim();
  $('new-chat').disabled = !state.caps?.create || state.busy;
}

$('message').addEventListener('input', () => { autosize(); saveDraft(); refreshComposer(); });

function autosize() {
  const t = $('message');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
}

$('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('message').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
$('stop').addEventListener('click', async () => {
  if (!state.currentId) return;
  try { await call('POST', `/conversations/${state.currentId}/cancel`, {}); }
  catch (e) { banner(e.message, 'error'); }
});

/* ---------- nav (mobile) ---------- */
function openNav() {
  document.body.dataset.nav = 'open';
  $('scrim').hidden = false;
  $('menu').setAttribute('aria-expanded', 'true');
  $('sidebar').querySelector('button:not([disabled]):not([hidden])')?.focus();
}
function closeNav() {
  if (document.body.dataset.nav === 'open') $('menu').focus();
  delete document.body.dataset.nav;
  $('scrim').hidden = true;
  $('menu').setAttribute('aria-expanded', 'false');
}
$('menu').addEventListener('click', () => (document.body.dataset.nav === 'open' ? closeNav() : openNav()));
$('scrim').addEventListener('click', closeNav);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeNav();
});

/* ---------- static controls ---------- */
$('new-chat').addEventListener('click', newChat);
$('sign-out').addEventListener('click', async () => {
  try { await call('POST', '/logout', {}); }
  catch { if (state.me) banner('Sign-out not confirmed. Close this browser session.', 'error'); return; }
  signedOut();
});
$('load-more').addEventListener('click', () => loadHistory(false));
$('archive-toggle').addEventListener('click', () => {
  state.list.archived = !state.list.archived;
  $('archive-toggle').setAttribute('aria-pressed', String(state.list.archived));
  $('archive-toggle').textContent = state.list.archived ? 'Back to recent chats' : 'Archived chats';
  refreshHistory();
});
let searchTimer;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.list.q = e.target.value.trim(); loadHistory(true); }, 220);
});

function applyPreferences(next) {
  const changed = state.caps.preferences.simple !== next.simple;
  state.caps.preferences = next;
  document.documentElement.dataset.theme = next.theme;
  $('projects').hidden = !state.caps.projects || simple();
  if (changed && !state.busy) {
    if (simple() && (state.project || state.mode === 'standard')) newChat();
    else { renderMode(); renderList(); refreshComposer(); }
  }
}

async function refreshAccess() {
  if (!state.caps?.preferences || !navigator.onLine) return;
  const current = state.caps;
  try {
    const updated = await call('GET', '/capabilities');
    if (state.caps === current && updated.preferences && !state.busy) applyPreferences(updated.preferences);
  } catch {
    if (state.caps === current) banner('Unable to refresh access. Reconnecting…', 'error');
  }
}
window.addEventListener('offline', () => banner('Offline. Reconnect to continue.', 'error'));
window.addEventListener('online', () => { banner(''); refreshAccess(); });
window.addEventListener('pageshow', event => { if (event.persisted) refreshAccess(); });

/* ---------- boot ---------- */
async function boot() {
  let me;
  try { me = await call('GET', '/me'); }
  catch { signedOut(); return; }
  state.me = me; state.csrf = me.csrf;
  let caps;
  try { caps = await call('GET', '/capabilities'); }
  catch { signedOut(); return; }
  state.caps = caps;
  document.body.dataset.view = 'signed-in';
  document.querySelector('.app').removeAttribute('aria-hidden');
  $('user-name').textContent = me.name;
  shell.enable(caps, call, applyPreferences, renderInteraction);
  if (caps.preferences) {
    applyPreferences(caps.preferences);
    refreshTimer = setInterval(refreshAccess, 5000);
  }
  if (!caps.modes.length && !caps.projects && !caps.temporaryChat && (caps.administration || caps.audit || caps.operations)) {
    for (const id of ['composer', 'history', 'archive-toggle', 'new-chat']) $(id).hidden = true;
    $('chat-title').textContent = 'Tenant operations';
    welcome.querySelector('h2').textContent = 'Manage your tenant';
    welcome.querySelector('p').textContent = 'Open the sidebar to review authorized settings. This account has no conversation access.';
    return;
  }
  if (!caps.modes.length && !caps.projects && !caps.temporaryChat) {
    $('new-chat').disabled = true;
    denied();
    banner('Personal chat is not available for this account.', 'error', { href: `${api}/login`, label: 'Sign in' });
    return;
  }
  if (caps.search) $('search-region').hidden = false;
  $('new-chat').hidden = !caps.create || !caps.personalChat;
  const sel = $('model');
  for (const m of caps.models ?? []) {
    const o = document.createElement('option');
    o.value = m.id; o.textContent = m.name; sel.append(o);
  }
  sel.hidden = (caps.models ?? []).length === 0;
  startConversation(null);
  temporary.enable(caps.temporaryChat);
  if (!caps.modes.length && !caps.projects) {
    $('chat-title').textContent = 'Temporary Chat only';
    $('archive-toggle').hidden = $('history').hidden = true;
    welcome.querySelector('p').textContent = 'Choose Temporary Chat to begin. Persistent history is unavailable.';
  }
  if (caps.projects) {
    $('projects').hidden = !!simple();
    $('member-id').textContent = me.member;
    $('create-project').hidden = !caps.createProject;
    try { await loadProjects(); } catch (error) { if (state.caps) banner(error.message, 'error'); }
  }
}

boot();