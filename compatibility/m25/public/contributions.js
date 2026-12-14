import { mountAdmin } from './admin.js';

// Only bundled contributions can be registered. Route fragments and event
// names select an existing entry; neither supplies code or a module URL.
export function contributions() {
  const routes = new Map(), commands = new Map(), renderers = new Map();
  const dialog = document.getElementById('panel');
  const root = document.getElementById('panel-body');
  const slot = document.getElementById('account-actions');
  let cleanup, active, opener;
  const leave = () => {
    if (!active) return;
    if (location.hash === active) history.replaceState(null, '', location.pathname);
    active = null;
    cleanup?.(); cleanup = null;
    root.replaceChildren();
    dialog.close();
    opener?.focus(); opener = null;
  };
  const route = () => {
    const entry = routes.get(location.hash);
    if (active === location.hash) return;
    leave();
    if (!entry) return;
    active = location.hash;
    opener = entry.button;
    document.getElementById('panel-title').textContent = entry.title;
    cleanup = entry.mount(root);
    dialog.showModal();
    document.getElementById('panel-close').focus();
  };
  function register({ id, title, command, mount }) {
    if (routes.has('#' + id) || commands.has(command)) throw new Error('duplicate contribution');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'btn btn-quiet'; button.id = id;
    button.textContent = title;
    button.setAttribute('aria-keyshortcuts', `Alt+Shift+${command.toUpperCase()}`);
    const open = () => {
      history.replaceState(null, '', '#' + id);
      route();
    };
    button.addEventListener('click', open);
    routes.set('#' + id, { title, mount, button });
    commands.set(command, open);
    slot.append(button);
  }
  function reset() {
    leave(); slot.replaceChildren();
    routes.clear(); commands.clear(); renderers.clear();
    delete document.documentElement.dataset.theme;
  }
  function enable(caps, call, applyPreferences, renderNote) {
    if (caps.personalAgent || caps.projects) renderers.set('note', renderNote);
    if (caps.preferences) register({ id: 'appearance', title: 'Appearance', command: 'p', mount(target) {
      const template = document.getElementById('appearance-form');
      target.append(template.content.cloneNode(true));
      const form = target.querySelector('form');
      const { theme, simple } = form.elements;
      theme.value = caps.preferences.theme;
      simple.checked = caps.preferences.simple;
      simple.parentElement.hidden = !(caps.personalChat && (caps.projects || caps.personalAgent));
      form.onsubmit = async e => {
        e.preventDefault();
        const save = form.querySelector('button');
        save.disabled = true;
        try {
          const next = await call('POST', '/preferences', { theme: theme.value, simple: simple.checked });
          if (!form.isConnected) return;
          applyPreferences(next);
          leave();
        } catch {
          form.querySelector('[role=alert]').textContent = 'Could not save your preferences.';
          save.disabled = false;
        }
      };
    } });
    if (caps.administration || caps.audit || caps.operations) register({ id: 'administration',
      title: caps.administration ? 'Administration' : 'Audit', command: 'a',
      mount: root => mountAdmin({ root, call, caps }) });
    route();
  }
  document.getElementById('panel-close').addEventListener('click', leave);
  dialog.addEventListener('cancel', e => { e.preventDefault(); leave(); });
  window.addEventListener('hashchange', route);
  window.addEventListener('keydown', e => {
    if (!e.altKey || !e.shiftKey || document.querySelector('dialog[open]')) return;
    const command = commands.get(e.key.toLowerCase());
    if (command) { e.preventDefault(); command(); }
  });
  return { enable, reset, render(name, event) {
    const renderer = renderers.get(name);
    if (!renderer) return false;
    renderer(event);
    return true;
  } };
}
