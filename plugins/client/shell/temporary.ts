import { temporaryView, type TemporaryView } from '../../../packages/contracts/temporary.js'
import type { Session } from './chat.js'

// M38.C Temporary Chat entry and modal. Temporary is Chat-only: this surface
// never switches mode, agent or project and never falls back to the personal
// composer or history. Every response is re-authorized server-side, nothing
// is stored in the browser, and every node is built with textContent: no HTML
// sinks, no router, no console. The fragment is never an identity: reload and
// Back reauthorize with GET only, and a room the server no longer owns is
// shown as ended, never recreated silently.

const HASH = '#temporary'
const POLL_MS = 200

export function mountTemporary(session: Session): void {
  const { signal, request } = session
  const get = (id: string): HTMLElement => document.getElementById(id)!
  const entry = get('temporary') as HTMLButtonElement
  const dialog = get('temp-dialog') as HTMLDialogElement
  const status = get('temp-status') as HTMLParagraphElement
  const feed = get('temp-feed') as HTMLDivElement
  const form = get('temp-form') as HTMLFormElement
  const input = get('temp-message') as HTMLTextAreaElement
  const send = get('temp-send') as HTMLButtonElement
  const stop = get('temp-stop') as HTMLButtonElement
  const close = get('temp-close') as HTMLButtonElement

  let epoch = 0 // every join, leave, end or wipe invalidates in-flight work
  let roomId = ''
  let expiry = 0
  let running = false
  let timer = 0
  let busy = false
  let ended = false
  let rendered = 0

  const say = (text: string, kind?: string) => {
    status.textContent = text
    if (kind) status.dataset.kind = kind
    else delete status.dataset.kind
  }
  const clock = (ms: number) => new Date(ms).toLocaleTimeString()

  const clearView = () => {
    feed.replaceChildren()
    input.value = ''
    rendered = 0
    feed.scrollTop = feed.scrollHeight
  }

  const refresh = () => {
    stop.hidden = !roomId || ended
    stop.disabled = false
    close.hidden = false
    input.disabled = busy || running || ended || !roomId
    send.disabled = busy || running || ended || !roomId || !input.value.trim()
  }

  const stopTimer = () => { clearTimeout(timer); timer = 0 }

  const end = (text: string, kind = 'ended') => {
    epoch += 1
    stopTimer()
    roomId = ''
    clearTimeout(expiry)
    running = false
    busy = false
    ended = true
    clearView()
    say(text, kind)
    input.disabled = true
    send.disabled = true
    stop.hidden = true
    close.hidden = false
    close.focus()
  }

  const article = (role: 'user' | 'assistant', text: string, cls?: string) => {
    const el = document.createElement('article')
    el.className = cls ?? role
    const h = document.createElement('h2')
    h.textContent = role === 'user' ? 'You' : 'Stillroom'
    const body = document.createElement('div')
    body.textContent = text
    el.append(h, body)
    return el
  }

  // The server view replaces the transcript; text stays plain textContent.
  const render = (view: TemporaryView) => {
    const messages = view.messages
    for (let i = rendered; i < messages.length; i++) {
      const m = messages[i]!
      feed.append(article(m.role, m.text))
    }
    rendered = messages.length
    feed.querySelector('.temp-draft')?.remove()
    if (view.draft) feed.append(article('assistant', view.draft, 'temp-draft'))
    feed.scrollTop = feed.scrollHeight
  }

  const setHash = (on: boolean) => {
    const base = location.pathname + location.search
    if (on && location.hash !== HASH) history.pushState(null, '', base + HASH)
    if (!on && location.hash === HASH) history.replaceState(null, '', base)
  }

  // Never leave a stale transcript on screen while a poll is hung. A server
  // lease remains authoritative even if the client clock moves backwards.
  const update = (view: TemporaryView) => {
    if (view.id !== roomId || view.expiresAt <= Date.now()) return end('Temporary chat ended.')
    running = view.status === 'running'
    render(view)
    say(`Expires at ${clock(view.expiresAt)} · ${running ? 'Thinking…' : 'Room open'}`, running ? 'running' : 'open')
    refresh()
    timer = window.setTimeout(() => void poll(), POLL_MS)
  }

  const poll = async () => {
    const gen = epoch
    try {
      const view = temporaryView.parse(await request(`temporary/${roomId}`))
      if (!signal.aborted && gen === epoch) update(view)
    } catch {
      if (!signal.aborted && gen === epoch) end('Temporary chat ended or is unavailable.')
    }
  }

  const join = async (create: boolean) => {
    if (signal.aborted) return
    epoch += 1
    const gen = epoch
    stopTimer()
    roomId = ''
    clearTimeout(expiry)
    running = false
    busy = true
    ended = false
    clearView()
    stop.hidden = true
    close.hidden = false
    input.disabled = true
    send.disabled = true
    if (!dialog.open) dialog.showModal()
    say(create ? 'Opening a temporary room…' : 'Rejoining your temporary room…')
    try {
      const parsed = temporaryView.safeParse(create ? await request('temporary', {}) : await request('temporary'))
      if (!parsed.success) throw new Error('Unexpected room state')
      if (signal.aborted || gen !== epoch) return
      if (parsed.data.expiresAt <= Date.now()) return end('This temporary chat has expired.')
      roomId = parsed.data.id
      expiry = window.setTimeout(() => end('This temporary chat has expired.'), parsed.data.expiresAt - Date.now())
      busy = false
      setHash(true)
      update(parsed.data)
      if (!input.disabled) input.focus()
    } catch {
      if (signal.aborted || gen !== epoch) return
      end(create ? 'Temporary chat could not be opened.' : 'No active temporary chat for this login.')
      return
    }
    refresh()
  }

  const leave = () => {
    // Leaving clears the view but never ends or extends the lease; the room
    // keeps running for this login until it expires, is stopped or revoked.
    epoch += 1
    stopTimer()
    roomId = ''
    clearTimeout(expiry)
    running = false
    busy = false
    ended = false
    clearView()
    say('')
    dialog.close()
    setHash(false)
  }

  const submit = async () => {
    const id = roomId
    if (!id || ended || running || busy || signal.aborted || !input.value.trim()) return
    const text = input.value.trim()
    stopTimer()
    const gen = ++epoch
    busy = true
    input.value = ''
    send.disabled = true
    try {
      const parsed = temporaryView.safeParse(await request(
        `temporary/${encodeURIComponent(id)}/messages`, { key: crypto.randomUUID(), text }))
      if (!parsed.success) throw new Error('Unexpected room state')
      if (signal.aborted || gen !== epoch || id !== roomId) return
      busy = false
      update(parsed.data)
    } catch {
      if (signal.aborted || gen !== epoch) return
      end('Send not confirmed. Rejoin to check before retrying.', 'error')
    }
  }

  entry.addEventListener('click', () => { session.closeNav(); void join(true) }, { signal })
  form.addEventListener('submit', event => { event.preventDefault(); void submit() }, { signal })
  input.addEventListener('input', refresh, { signal })
  input.addEventListener('keydown', event => {
    // Enter sends, Shift+Enter makes a new line, matching the personal composer.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void submit()
    }
  }, { signal })
  stop.addEventListener('click', async () => {
    const id = roomId
    if (!id || signal.aborted) return
    stopTimer()
    const gen = ++epoch
    stop.disabled = send.disabled = input.disabled = true
    try {
      await request(`temporary/${encodeURIComponent(id)}/stop`, {})
    } catch {
      if (signal.aborted || gen !== epoch) return
      end('Stop not confirmed. Rejoin to check the room.', 'error')
      return
    }
    if (signal.aborted || gen !== epoch) return
    // Stop clears the draft and transcript in every tab; the next poll from
    // another tab sees the room is gone and clears its view the same way.
    end('Temporary chat ended. This view was cleared.')
  }, { signal })
  close.addEventListener('click', leave, { signal })
  // Escape and backdrop dismissal leave the room like the close button.
  dialog.addEventListener('cancel', leave, { signal })
  dialog.addEventListener('click', event => { if (event.target === dialog) leave() }, { signal })
  // Alt+Shift+N belongs to this modal while it is active, not to New chat.
  dialog.addEventListener('keydown', event => {
    if (!event.repeat && event.altKey && event.shiftKey && event.code === 'KeyN') event.preventDefault()
  }, { signal })

  // The shell aborts the session and remounts on Back, Forward or pagehide.
  signal.addEventListener('abort', () => {
    epoch += 1
    stopTimer()
    roomId = ''
    clearTimeout(expiry)
    running = false
    busy = false
    ended = false
    clearView()
    if (dialog.open) dialog.close()
    entry.hidden = true
    say('')
  }, { once: true })

  refresh()
  if (location.hash === HASH) void join(false)
}
