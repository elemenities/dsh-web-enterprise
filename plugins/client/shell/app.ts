import { mountChat, type Session } from './chat.js'
import { mountAdmin } from './admin.js'
import { mountProjects } from './projects.js'
import { mountTemporary } from './temporary.js'

const get = (id: string) => document.getElementById(id)!
const root = '/api/v1/'
const app = get('app')
const login = get('login')
const local = get('local') as HTMLFormElement
const password = get('password') as HTMLInputElement
const account = get('account')
const sidebar = get('sidebar')
const menu = get('menu')
const mobile = matchMedia('(max-width: 760px)')
let lifetime = new AbortController()

function drawer(open: boolean) {
  const expanded = mobile.matches && open
  app.classList.toggle('nav-open', expanded)
  const returnFocus = sidebar.contains(document.activeElement)
  get('topbar').inert = expanded
  sidebar.inert = mobile.matches && !expanded
  get('main').inert = expanded
  menu.setAttribute('aria-expanded', String(expanded))
  if (expanded) get('close-nav').focus()
  else if (mobile.matches && returnFocus) menu.focus()
}

// Each login owns its commands, listeners, draft and streaming connections.
// No authority is restored from the URL, browser storage or an old page.
function reset() {
  lifetime.abort()
  lifetime = new AbortController()
  drawer(false)
  account.textContent = ''
  local.reset()
  app.hidden = login.hidden = true
  get('loading').hidden = false
  return lifetime.signal
}

function signedOut(reason: string) {
  reset()
  // Sign-out always clears a stale resume hash; the login gate is the only
  // surface until a fresh authorization succeeds.
  history.replaceState(null, '', location.pathname + location.search)
  get('loading').hidden = true
  login.hidden = false
  get('login-error').textContent = reason
  get('login-error').hidden = !reason
  get('oidc').hidden = document.documentElement.dataset.oidc !== 'true'
  local.hidden = document.documentElement.dataset.local !== 'true'
  get('divider').hidden = get('oidc').hidden || local.hidden
  if (get('oidc').hidden) get('username').focus()
  else get('oidc').focus()
}

// Only entries in this bundle can occupy a slot or bind a command. A server
// action selects a contribution, never a module name or executable content.
type Contribution = {
  slot: string
  requires: readonly string[]
  mount(session: Session): void
}
const contributions: Contribution[] = [
  { slot: 'chat', requires: ['chat.personal.read'], mount: mountChat },
  {
    slot: 'new-chat', requires: ['chat.personal.read', 'chat.personal.create', 'chat.personal.send'],
    mount({ signal }) {
      const button = get('new-chat')
      button.setAttribute('aria-keyshortcuts', 'Alt+Shift+N')
      signal.addEventListener('abort', () => button.removeAttribute('aria-keyshortcuts'), { once: true })
      document.addEventListener('keydown', event => {
        // The temporary modal owns the shortcut while it is active.
        if ((get('temp-dialog') as HTMLDialogElement).open) return
        if (!event.repeat && event.altKey && event.shiftKey && event.code === 'KeyN') {
          event.preventDefault()
          button.click()
        }
      }, { signal })
    },
  },
  {
    // Temporary Chat is an independent dual grant: never implied by the
    // personal Chat grants, and never a mode inside the personal composer.
    slot: 'temporary', requires: ['chat.temporary.create'],
    mount: mountTemporary,
  },
]

function mount(session: Session) {
  const { actions, signal } = session
  get('history-region').hidden = true
  get('loading').hidden = true
  app.hidden = false
  menu.addEventListener('click', () => drawer(true), { signal })
  get('close-nav').addEventListener('click', session.closeNav, { signal })
  mobile.addEventListener('change', session.closeNav, { signal })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && app.classList.contains('nav-open')) session.closeNav()
  }, { signal })
  for (const contribution of contributions) {
    const slot = get(contribution.slot)
    slot.hidden = !contribution.requires.every(action => actions.has(action))
    if (!slot.hidden) contribution.mount(session)
  }
  const controls = get('controls')
  controls.hidden = !['role.manage', 'audit.read', 'settings.personal'].some(action => actions.has(action))
  if (!controls.hidden) mountAdmin(session)
  const work = actions.has('project.list') || actions.has('agent.personal.run')
  get('work-controls').hidden = !work
  if (work) mountProjects(session)
  sidebar.hidden = menu.hidden = get('chat').hidden && !work && get('temporary').hidden
  get('denied').hidden = !get('chat').hidden
}

const expired = 'Your access changed or expired. Sign in again.'
const unavailable = 'Could not verify access. Check your connection and reload.'
async function boot() {
  const signal = reset()
  const leave = (reason: string) => { if (!signal.aborted) signedOut(reason) }
  const denied = () => leave(expired)
  try {
    const response = await fetch(root + 'me', { signal, redirect: 'error' })
    if (response.status === 401) return leave('')
    if (!response.ok) return leave(unavailable)
    const { name, csrf } = await response.json()
    if (typeof name !== 'string' || typeof csrf !== 'string' || !csrf) return leave(unavailable)
    signal.throwIfAborted()
    async function request(path: string, body?: unknown) {
      const response = await fetch(root + path, { signal, redirect: 'error', ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF': csrf }, body: JSON.stringify(body),
      }) })
      if (response.status === 401 || response.status === 403) denied()
      signal.throwIfAborted()
      if (!response.ok) throw new Error((await response.json()).code)
      return response.status === 204 ? undefined : response.json()
    }
    // M32 sends one authorized snapshot, then closes this connection on
    // revocation. Never let EventSource silently reconnect as another user.
    const access = new EventSource(root + 'capabilities')
    signal.addEventListener('abort', () => access.close(), { once: true })
    access.onerror = () => leave(navigator.onLine ? expired : 'Offline. Reconnect to verify access.')
    access.addEventListener('capabilities', async event => {
      try {
        const { actions } = JSON.parse(event.data)
        const current = await request('me')
        if (current?.csrf !== csrf || !Array.isArray(actions)) return denied()
        if (signal.aborted) return
        account.textContent = name
        get('logout').addEventListener('click', async () => {
          access.close()
          app.hidden = true
          get('loading').hidden = false
          try { await request('logout', {}); leave('Signed out.') }
          catch { leave('Sign-out could not be confirmed. Reload to check your session.') }
        }, { signal })
        // Back and Forward repeat authentication and fetch a new snapshot.
        const target = (id: string | null) => {
          const hash = id === null ? '' : `#chat/${id}`
          if (location.hash !== hash) history.pushState(null, '', location.pathname + hash)
        }
        mount({ signal, actions: new Set(actions), request, closeNav: () => drawer(false), denied, target })
      } catch { leave(unavailable) }
    }, { once: true })
  } catch { leave(unavailable) }
}

local.addEventListener('submit', async event => {
  event.preventDefault()
  const body = JSON.stringify({ username: (get('username') as HTMLInputElement).value, password: password.value })
  const signal = reset()
  try {
    const result = await fetch(root + 'local', { method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'X-Login': 'local' }, body })
    if (signal.aborted) return
    if (result.status === 204) await boot()
    else signedOut(result.status === 429 ? 'Too many attempts. Try again later.' : 'Sign-in failed. Check your credentials.')
  } catch { if (!signal.aborted) signedOut(unavailable) }
})
window.addEventListener('pagehide', reset)
window.addEventListener('pageshow', event => { if (event.persisted) void boot() })
window.addEventListener('offline', () => signedOut('Offline. Reconnect to verify access.'))
window.addEventListener('online', boot)
window.addEventListener('popstate', boot)
void boot()
