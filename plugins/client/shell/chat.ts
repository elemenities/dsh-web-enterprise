import { z } from 'zod'
import { snapshot, type Submission } from '../../../packages/contracts/chat.js'
import { markdown } from './markdown.js'

export interface Session {
  signal: AbortSignal
  actions: ReadonlySet<string>
  request: (path: string, body?: unknown) => Promise<unknown>
  closeNav: () => void
  denied: () => void
}

// API boundaries: history GET and each SSE frame share this full-snapshot shape.
const receipt = z.strictObject({ id: z.uuid(), attempt: z.uuid() })
const frame = snapshot.extend(receipt.shape)
type Frame = z.infer<typeof frame>
const denied = z.strictObject({ status: z.literal('denied') })
const list = z.strictObject({
  items: z.array(z.strictObject({ id: z.uuid(), status: snapshot.shape.status })).max(20),
  next: z.uuid().nullable(),
})

export function mountChat(session: Session): void {
  const get = (id: string) => document.getElementById(id)!
  const newChat = get('new-chat') as HTMLButtonElement
  const historyNav = get('history')
  const region = get('history-region')
  const more = get('more') as HTMLButtonElement
  const transcript = get('transcript')
  const empty = get('empty')
  const status = get('status')
  const retry = get('retry')
  const composer = get('composer')
  const message = get('message') as HTMLTextAreaElement
  const send = get('send') as HTMLButtonElement
  const stop = get('stop') as HTMLButtonElement
  const { signal } = session
  const canSend = session.actions.has('chat.personal.send')
  const canCreate = canSend && session.actions.has('chat.personal.create')

  let currentId: string | null = null
  let currentAttempt = ''
  let generation = 0
  let source: EventSource | null = null
  let pending: { submission: Submission; target: string | null } | null = null
  let busy = false
  let running = false
  let after: string | null = null
  let listed = 0
  let listing = 0
  let blocked = false
  let retryAction: (() => void) | undefined

  const closeEvents = () => { source?.close(); source = null }

  const refresh = () => {
    composer.hidden = !canSend || (!currentId && !canCreate)
    send.disabled = busy || running || blocked || !!pending || !message.value.trim()
    stop.hidden = !running || !currentAttempt || blocked
    send.hidden = !stop.hidden
    message.disabled = busy || blocked || !!pending
    newChat.disabled = busy
  }

  const fail = (reason: string, next: () => void) => {
    status.textContent = reason
    retryAction = next
    retry.hidden = false
  }

  const scroll = () => {
    const viewport = transcript.parentElement!
    viewport.scrollTop = viewport.scrollHeight
  }

  const article = (role: 'user' | 'assistant', text: string, cls?: string) => {
    const el = document.createElement('article')
    el.className = cls ?? role
    const h = document.createElement('h2')
    h.textContent = role === 'user' ? 'You' : 'Stillroom'
    const body = document.createElement('div')
    if (role === 'assistant') body.append(markdown(text))
    else body.textContent = text
    el.append(h, body)
    return el
  }

  // Every snapshot replaces the transcript; frames stay bound to one conversation.
  const render = (snap: Frame) => {
    currentAttempt = snap.attempt
    // Durable records are immutable. Reuse them when only the draft changes.
    if (transcript.firstElementChild?.getAttribute('data-id') !== snap.messages[0]?.id) transcript.replaceChildren()
    transcript.querySelector('.draft')?.remove()
    for (let i = transcript.childElementCount; i < snap.messages.length; i++) {
      const m = snap.messages[i]!
      const node = article(m.role, m.text)
      node.dataset.id = m.id
      transcript.append(node)
    }
    if (snap.draft) transcript.append(article('assistant', snap.draft, 'assistant draft'))
    empty.hidden = snap.messages.length > 0 || snap.draft !== ''
    running = snap.status === 'running'
    status.textContent = running ? 'Thinking…'
      : snap.status === 'aborted' ? 'Stopped.'
      : snap.status === 'failed' ? 'This turn could not be completed.' : ''
    blocked = snap.status === 'failed'
    scroll()
    if (!running) closeEvents()
    refresh()
  }

  const openEvents = (id: string) => {
    closeEvents()
    const gen = generation
    const es = new EventSource(`/api/v1/conversations/${encodeURIComponent(id)}/events`)
    source = es
    const reconnect = () => {
      if (signal.aborted || source !== es || generation !== gen) return
      closeEvents()
      blocked = true
      fail('Connection lost. Reconnect to check this turn.', () => void open(id))
      refresh()
    }
    es.onmessage = (event: MessageEvent) => {
      if (signal.aborted || source !== es || generation !== gen) return
      let data: unknown
      try { data = JSON.parse(event.data) } catch { return reconnect() }
      if (denied.safeParse(data).success) { session.denied(); return }
      const parsed = frame.safeParse(data)
      if (!parsed.success || parsed.data.id !== id || parsed.data.attempt !== currentAttempt) return reconnect()
      render(parsed.data)
    }
    es.onerror = reconnect
  }

  const markActive = () => {
    for (const child of historyNav.children) {
      const btn = child as HTMLElement
      if (btn.dataset.id === currentId) btn.setAttribute('aria-current', 'true')
      else btn.removeAttribute('aria-current')
    }
  }

  const open = async (id: string) => {
    if (busy || signal.aborted) return
    generation += 1
    const gen = generation
    closeEvents()
    currentId = id
    currentAttempt = ''
    running = false
    pending = null
    retry.hidden = true
    status.textContent = 'Loading conversation…'
    transcript.replaceChildren()
    message.value = ''
    empty.hidden = true
    blocked = true
    refresh()
    markActive()
    try {
      const snap = frame.parse(await session.request(`conversations/${id}/history`))
      if (signal.aborted || gen !== generation) return
      if (snap.id !== id) throw new Error('Unexpected conversation')
      stop.disabled = false
      render(snap)
      if (running) openEvents(id)
    } catch {
      if (signal.aborted || gen !== generation) return
      fail('Could not load this conversation.', () => void open(id))
    }
    refresh()
  }

  const startNew = () => {
    if (busy || !canCreate || signal.aborted) return
    generation += 1
    closeEvents()
    currentId = null
    currentAttempt = ''
    running = false
    pending = null
    retry.hidden = true
    status.textContent = ''
    transcript.replaceChildren()
    empty.hidden = false
    message.value = ''
    blocked = false
    markActive()
    session.closeNav()
    refresh()
    message.focus()
  }

  const post = async () => {
    if (!pending || busy) return
    busy = true
    status.textContent = 'Sending…'
    refresh()
    const { submission, target } = pending
    const gen = generation
    try {
      const parsed = receipt.safeParse(target
        ? await session.request(`conversations/${encodeURIComponent(target)}/messages`, submission)
        : await session.request('conversations', submission))
      if (signal.aborted || gen !== generation) return
      if (!parsed.success || (target && parsed.data.id !== target)) throw new Error('Unexpected receipt')
      pending = null
      busy = false
      currentId = parsed.data.id
      currentAttempt = parsed.data.attempt
      empty.hidden = true
      running = true
      stop.disabled = false
      status.textContent = 'Waiting for a reply…'
      openEvents(parsed.data.id)
      if (!target) void loadHistory(true)
    } catch {
      if (signal.aborted || gen !== generation) return
      busy = false
      fail('Send not confirmed. Retry the same message.', () => void post())
    }
    refresh()
  }

  const submit = async () => {
    if (busy || running || blocked || pending || !canSend || signal.aborted) return
    const text = message.value.trim()
    if (!text || (!currentId && !canCreate)) return
    pending = { submission: { key: crypto.randomUUID(), text, mode: 'chat', model: 'local' }, target: currentId }
    empty.hidden = true
    message.value = ''
    transcript.append(article('user', text, 'user draft'))
    scroll()
    retry.hidden = true
    await post()
  }

  const historyButton = (id: string) => {
    listed += 1
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.id = id
    btn.textContent = `Chat ${listed}`
    return btn
  }

  const loadHistory = async (reset: boolean) => {
    const version = ++listing
    more.disabled = true
    try {
      const parsed = list.safeParse(await session.request(
        reset || after === null ? 'conversations' : `conversations?after=${encodeURIComponent(after)}`))
      if (signal.aborted || version !== listing) return
      if (!parsed.success) throw new Error('Malformed list')
      if (reset) { historyNav.replaceChildren(); listed = 0 }
      for (const item of parsed.data.items) historyNav.append(historyButton(item.id))
      after = parsed.data.next
      more.hidden = parsed.data.next === null
      region.hidden = historyNav.children.length === 0
      markActive()
    } catch {
      if (signal.aborted || version !== listing) return
      region.hidden = more.hidden = false
      more.textContent = 'Retry loading conversations'
    } finally {
      if (!signal.aborted && version === listing) more.disabled = false
    }
  }

  historyNav.addEventListener('click', event => {
    const id = (event.target as HTMLElement).dataset.id
    if (!id || busy) return
    session.closeNav()
    void open(id)
  }, { signal })
  more.addEventListener('click', () => {
    more.textContent = 'More'
    void loadHistory(false)
  }, { signal })
  message.addEventListener('input', refresh, { signal })
  message.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void submit()
    }
  }, { signal })
  newChat.addEventListener('click', startNew, { signal })
  composer.addEventListener('submit', (e) => { e.preventDefault(); void submit() }, { signal })
  stop.addEventListener('click', () => {
    if (signal.aborted || busy || !running || !currentId || !currentAttempt) return
    const id = currentId
    const attempt = currentAttempt
    stop.disabled = true
    session.request(`conversations/${id}/cancel`, { attempt }).catch(() => {
      if (!signal.aborted && running && attempt === currentAttempt) {
        fail('Stop not confirmed. Check this turn.', () => void open(id))
      }
    })
  }, { signal })
  retry.addEventListener('click', () => {
    if (signal.aborted || busy) return
    retry.hidden = true
    status.textContent = ''
    retryAction?.()
  }, { signal })

  signal.addEventListener('abort', () => {
    closeEvents()
    transcript.replaceChildren()
    historyNav.replaceChildren()
    region.hidden = true
    more.hidden = true
    status.textContent = ''
    retry.hidden = true
    stop.hidden = true
    message.value = ''
  }, { once: true })

  empty.hidden = !canCreate
  status.textContent = canCreate ? '' : 'Select an existing conversation to read it.'
  refresh()
  void loadHistory(true)
}
