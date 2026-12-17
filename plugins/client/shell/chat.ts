import { z } from 'zod'
import { snapshot, type Submission } from '../../../packages/contracts/chat.js'
import { markdown } from './markdown.js'

export interface Session {
  signal: AbortSignal
  actions: ReadonlySet<string>
  request: (path: string, body?: unknown) => Promise<unknown>
  closeNav: () => void
  denied: () => void
  /**
   * Reflects the open conversation in the opaque URL hash `#chat/<uuid>`;
   * an empty id clears the hash (New Chat, deletion, sign-out). The hash is
   * a resume hint only: every boot, Back or reload reauthorizes first, and
   * no transcript is ever stored in the browser.
   */
  target: (id: string | null) => void
}

// History adds authorized metadata to the same snapshot used for streaming.
const receipt = z.strictObject({ id: z.uuid(), attempt: z.uuid() })
const frame = snapshot.extend(receipt.shape)
type Frame = z.infer<typeof frame>
const denied = z.strictObject({ status: z.literal('denied') })
const title = z.string().trim().min(1).max(100)
const metadata = { title, archived: z.boolean() }
const historyFrame = frame.extend(metadata)
const entries = z.strictObject({ id: z.uuid(), status: snapshot.shape.status, ...metadata })
const list = z.strictObject({ items: z.array(entries).max(20), next: z.uuid().nullable() })
type Entry = z.infer<typeof entries>

const HASH = /^#chat\/([a-f0-9-]{36})$/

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
  const search = get('search') as HTMLFormElement
  const query = get('q') as HTMLInputElement
  const archivedToggle = get('archived') as HTMLInputElement
  const noMatches = get('no-matches')
  const renameBtn = get('rename') as HTMLButtonElement
  const archiveBtn = get('archive') as HTMLButtonElement
  const deleteBtn = get('delete') as HTMLButtonElement
  const renameDialog = get('rename-dialog') as HTMLDialogElement
  const renameForm = get('rename-form') as HTMLFormElement
  const renameInput = get('title') as HTMLInputElement
  const renameError = get('rename-error')
  const deleteDialog = get('delete-dialog') as HTMLDialogElement
  const confirmInput = get('confirm') as HTMLInputElement
  const tools = get('conversation-tools')
  const renameCancel = get('rename-cancel')
  const deleteCancel = get('delete-cancel')
  const { signal } = session
  const canSend = session.actions.has('chat.personal.send')
  const canCreate = canSend && session.actions.has('chat.personal.create')
  const canSearch = session.actions.has('chat.search')
  const canUpdate = session.actions.has('chat.personal.update')
  const canDelete = session.actions.has('chat.personal.delete')

  let currentId: string | null = null
  let currentAttempt = ''
  let currentTitle = ''
  let currentArchived = false
  let generation = 0
  let source: EventSource | null = null
  let pending: { submission: Submission; target: string | null } | null = null
  let busy = false
  let running = false
  let after: string | null = null
  let blocked = false
  let retryAction: (() => void) | undefined
  let filter = { q: '', archived: false }
  let listing = 0

  const closeEvents = () => { source?.close(); source = null }

  const refresh = () => {
    composer.hidden = !canSend || (!currentId && !canCreate)
    send.disabled = busy || running || blocked || !!pending || !message.value.trim() || currentArchived
    stop.hidden = !running || !currentAttempt || blocked
    send.hidden = !stop.hidden
    // An archived chat is readable but cannot be sent until it is restored;
    // no mutation runs during a held turn.
    message.disabled = busy || blocked || !!pending || currentArchived
    newChat.disabled = busy
    const editable = !!currentId && !!currentAttempt && !busy && !running && !pending
    renameBtn.hidden = !canUpdate || !editable || currentArchived
    archiveBtn.hidden = !canUpdate || !editable
    archiveBtn.textContent = currentArchived ? 'Restore' : 'Archive'
    deleteBtn.hidden = !canDelete || !editable
    tools.hidden = renameBtn.hidden && archiveBtn.hidden && deleteBtn.hidden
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

  // Titles are plain text via textContent; never markup, a route or a path.
  const historyButton = (entry: Entry) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.id = entry.id
    btn.textContent = entry.title
    if (entry.archived) btn.title = 'Archived'
    return btn
  }

  const open = async (id: string) => {
    if (busy || signal.aborted) return
    generation += 1
    const gen = generation
    closeEvents()
    currentId = id
    currentAttempt = ''
    currentTitle = ''
    currentArchived = false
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
    session.target(id)
    try {
      const snap = historyFrame.parse(await session.request(`conversations/${id}/history`))
      if (signal.aborted || gen !== generation) return
      if (snap.id !== id) throw new Error('Unexpected conversation')
      currentTitle = snap.title
      currentArchived = snap.archived
      stop.disabled = false
      render(snap)
      if (running) openEvents(id)
    } catch {
      if (signal.aborted || gen !== generation) return
      fail('Could not load this conversation.', () => void open(id))
    }
    refresh()
  }

  const resetView = () => {
    generation += 1
    closeEvents()
    currentId = null
    currentAttempt = ''
    currentTitle = ''
    currentArchived = false
    running = false
    pending = null
    retry.hidden = true
    status.textContent = ''
    transcript.replaceChildren()
    empty.hidden = !canCreate
    message.value = ''
    blocked = false
    markActive()
    session.closeNav()
    session.target(null)
    refresh()
    if (canCreate) message.focus()
  }

  const startNew = () => {
    if (busy || !canCreate || signal.aborted) return
    resetView()
    if (query.value || archivedToggle.checked || filter.q) {
      query.value = ''
      archivedToggle.checked = false
      void loadList(true)
    }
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
      session.target(currentId)
      openEvents(parsed.data.id)
      // A first send allocates a new row; surface it without resending.
      if (!target) void loadList(true)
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
    if (!text || (!currentId && !canCreate) || currentArchived) return
    pending = { submission: { key: crypto.randomUUID(), text, mode: 'chat', model: 'local' }, target: currentId }
    empty.hidden = true
    message.value = ''
    transcript.append(article('user', text, 'user draft'))
    scroll()
    retry.hidden = true
    await post()
  }

  // Paging continues the submitted filter, not an unfinished search edit.
  const loadList = async (reset: boolean) => {
    const version = ++listing
    if (reset) {
      after = null
      filter = { q: canSearch ? query.value.trim() : '', archived: archivedToggle.checked }
    }
    more.disabled = true
    try {
      const response = filter.q || filter.archived
        ? await session.request('conversations/search', { ...filter, ...(after ? { after } : {}) })
        : await session.request(after ? `conversations?after=${after}` : 'conversations')
      if (signal.aborted || version !== listing) return
      const { items, next } = list.parse(response)
      if (!after) historyNav.replaceChildren()
      for (const item of items) {
        historyNav.append(historyButton(item))
        if (item.id === currentId) currentTitle = item.title
      }
      after = next
      more.hidden = !next
      more.textContent = 'More'
      noMatches.hidden = historyNav.childElementCount !== 0
      region.hidden = !canSearch && !canUpdate && !filter.archived && !historyNav.childElementCount
      markActive()
    } catch {
      if (signal.aborted || version !== listing) return
      if (!after) historyNav.replaceChildren()
      noMatches.hidden = true
      region.hidden = more.hidden = false
      more.textContent = 'Retry loading conversations'
    } finally {
      if (!signal.aborted && version === listing) more.disabled = false
    }
  }

  const mutate = async (id: string, action: string, body: object, done: () => void) => {
    if (busy || signal.aborted || id !== currentId) return
    busy = true
    retry.hidden = true
    refresh()
    try {
      await session.request(`conversations/${id}/${action}`, body)
      if (signal.aborted) return
      busy = false
      done()
      void loadList(true)
    } catch {
      if (signal.aborted) return
      busy = false
      fail('Change not confirmed. Check this conversation.', () => void open(id))
    }
    refresh()
  }

  search.addEventListener('submit', event => {
    event.preventDefault()
    if (signal.aborted || busy) return
    void loadList(true)
  }, { signal })
  archivedToggle.addEventListener('change', () => {
    if (signal.aborted || busy) return
    void loadList(true)
  }, { signal })

  renameBtn.addEventListener('click', () => {
    if (!canUpdate || !currentId || currentArchived || busy || signal.aborted) return
    renameInput.value = currentTitle
    renameError.hidden = true
    renameError.textContent = ''
    renameDialog.showModal()
    renameInput.select()
  }, { signal })
  // Native dialogs: Cancel, Escape and a backdrop click all just close.
  renameCancel.addEventListener('click', () => { renameDialog.close() }, { signal })
  deleteCancel.addEventListener('click', () => { deleteDialog.close() }, { signal })
  renameDialog.addEventListener('click', event => {
    if (event.target === renameDialog) renameDialog.close()
  }, { signal })
  deleteDialog.addEventListener('click', event => {
    if (event.target === deleteDialog) deleteDialog.close()
  }, { signal })
  renameForm.addEventListener('submit', event => {
    event.preventDefault()
    if (!currentId || signal.aborted) return
    const value = renameInput.value.trim()
    if (!title.safeParse(value).success) {
      renameError.textContent = 'Enter a title of 1–100 characters.'
      renameError.hidden = false
      return
    }
    const id = currentId
    renameDialog.close()
    void mutate(id, 'rename', { title: value }, () => { currentTitle = value })
  }, { signal })

  archiveBtn.addEventListener('click', () => {
    if (!canUpdate || !currentId || busy || running || signal.aborted) return
    const next = !currentArchived
    const id = currentId
    void mutate(id, 'archive', { archived: next }, () => { currentArchived = next })
  }, { signal })

  deleteBtn.addEventListener('click', () => {
    if (!canDelete || !currentId || busy || signal.aborted) return
    confirmInput.value = ''
    deleteDialog.showModal()
    confirmInput.focus()
  }, { signal })
  // Escape or cancel clears the typed confirmation; nothing is sent.
  deleteDialog.addEventListener('close', () => { confirmInput.value = '' }, { signal })
  deleteDialog.addEventListener('submit', event => {
    event.preventDefault()
    const id = currentId
    if (!id || signal.aborted || busy || confirmInput.value !== 'DELETE') return
    deleteDialog.close()
    // Confirm the tombstone first; the view resets only after the 204.
    void mutate(id, 'delete', { confirm: id }, resetView)
  }, { signal })

  historyNav.addEventListener('click', event => {
    const id = (event.target as HTMLElement).dataset.id
    if (!id || busy) return
    session.closeNav()
    void open(id)
  }, { signal })
  more.addEventListener('click', () => {
    more.textContent = 'More'
    void loadList(false)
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
    query.value = renameInput.value = confirmInput.value = ''
    archivedToggle.checked = false
    if (renameDialog.open) renameDialog.close()
    if (deleteDialog.open) deleteDialog.close()
  }, { once: true })

  search.hidden = false
  query.hidden = !canSearch
  empty.hidden = !canCreate
  status.textContent = canCreate ? '' : 'Select an existing conversation to read it.'
  refresh()
  void loadList(true)
  const boot = HASH.exec(location.hash)?.[1]
  if (boot && z.uuid().safeParse(boot).success) void open(boot)
}
