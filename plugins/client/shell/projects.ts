import { z } from 'zod'
import {
  answer, download, fileEntry, projectChange, projectCreate, projectDetail, projectSummary,
  removeFile, saveArtifact, upload, workItem, workReceipt, workSend, workView,
} from '../../../packages/contracts/projects.js'
import { markdown } from './markdown.js'
import type { Session } from './chat.js'

// M37.C project and Agent contributions for the Stillroom shell. Projects and
// Standard are independent grants. This panel never renders the personal Chat
// surface, never stores anything in the browser and builds every node with
// textContent: no HTML sinks, no router, no console. Every action is
// re-authorized server-side, so a downgrade removes these controls on the
// next mount because the capability stream is the only authority.

type Summary = z.infer<typeof projectSummary>
type Detail = z.infer<typeof projectDetail>
type Entry = z.infer<typeof fileEntry>
type View = z.infer<typeof workView>
type Mode = 'chat' | 'standard'
type Choice = 'upper' | 'lower' | 'allow' | 'deny'

// Only the server expires requests. Polling cannot extend the deadline.
const POLL_MS = 300
// Mirrors the server's project name, user key and flat .txt allowlist so an
// invalid input is reported before a request, never instead of a denial.
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u
const USER_KEY = /^[\w-]{43}$/
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}\.txt$/

function el<K extends keyof HTMLElementTagNameMap>(tag: K, init?: {
  class?: string
  text?: string
  type?: string
  attrs?: Record<string, string>
}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (init?.class !== undefined) node.className = init.class
  if (init?.text !== undefined) node.textContent = init.text
  if (init?.type !== undefined) node.setAttribute('type', init.type)
  for (const [key, value] of Object.entries(init?.attrs ?? {})) node.setAttribute(key, value)
  return node
}

export function mountProjects(session: Session): void {
  const { signal, actions, request } = session
  const host = document.getElementById('work-controls')
  if (!host || signal.aborted) return
  const canProjects = actions.has('project.list') && actions.has('project.read')
  const canCreate = canProjects && actions.has('project.create')
  const canPersonalAgent = actions.has('agent.personal.run')
  const canProjectChat = actions.has('project.chat.run')
  const canProjectAgent = actions.has('project.agent.run')
  const canRead = actions.has('file.read')
  const canWrite = canRead && actions.has('file.write')
  const canPersonalChat = actions.has('chat.personal.read') && actions.has('chat.personal.create') &&
    actions.has('chat.personal.send')
  if (!canProjects && !canPersonalAgent) return

  // ---- state -------------------------------------------------------------------------------
  let projects: Summary[] = []
  let selected: Detail | null = null
  let mode: Mode = 'chat'
  let workId: string | null = null
  let attempt = ''
  let running = false
  let busy = false
  let generation = 0
  let timer = 0
  let writer = true
  let completed = false
  let userKey = ''

  const stopPolling = () => {
    clearTimeout(timer)
    // Bumping the generation discards any in-flight poll so a response for a
    // conversation that is no longer selected can never render.
    generation += 1
    workId = null
    attempt = ''
    running = completed = false
    writer = true
    prompt.value = workStatus.textContent = ''
    transcript.replaceChildren()
    filesList.replaceChildren()
    uploadName.value = uploadText.value = memberInput.value = ''
    delete answerDialog.dataset.request
    answerDialog.close()
  }

  // ---- dialogs --------------------------------------------------------------------------------
  const dialogs: HTMLDialogElement[] = []
  const makeDialog = (id: string, label: string): HTMLDialogElement => {
    const dialog = el('dialog', { class: 'dialog project-dialog' })
    dialog.id = id
    dialog.setAttribute('aria-labelledby', `${id}-title`)
    const heading = el('h2', { text: label })
    heading.id = `${id}-title`
    const status = el('p', { class: 'project-status', attrs: { role: 'status' } })
    status.id = `${id}-status`
    const interaction = id === 'work-answer'
    const close = el('button', { class: 'btn-quiet', type: 'button', text: interaction ? 'Stop' : 'Close' })
    const dismiss = () => {
      if (interaction) stop.click()
      dialog.close()
    }
    close.addEventListener('click', dismiss, { signal })
    dialog.addEventListener('cancel', dismiss, { signal })
    const header = el('div', { class: 'project-row' })
    header.append(heading, close)
    dialog.append(header, status)
    dialog.addEventListener('click', event => { if (event.target === dialog) dismiss() }, { signal })
    document.body.append(dialog)
    dialogs.push(dialog)
    return dialog
  }
  const createDialog = canCreate ? makeDialog('project-create', 'New project') : undefined
  const manageDialog = makeDialog('project-manage', 'Manage project')
  const filesDialog = canRead ? makeDialog('project-files', 'Project files') : undefined
  const answerDialog = makeDialog('work-answer', 'Standard needs your answer')
  const keyDialog = makeDialog('user-key', 'Your user key')

  // Every dialog owns a status line; the work surface shares one #project-status.
  const say = (target: HTMLElement | undefined | null, text: string, error: boolean) => {
    const status = target?.querySelector<HTMLElement>('.project-status') ?? workStatus
    status.textContent = text
    status.classList.toggle('project-status-error', error)
  }

  // ---- sidebar navigation ------------------------------------------------------------------------
  const nav = el('nav', { class: 'project-nav', attrs: { 'aria-label': 'Projects' } })
  nav.id = 'project-nav'
  const heading = el('h2', { class: 'sidebar-heading', text: 'Projects' })
  heading.id = 'project-heading'
  nav.setAttribute('aria-labelledby', heading.id)
  const list = el('ul', { class: 'project-list' })
  list.id = 'project-list'
  const empty = el('p', { class: 'project-empty', text: 'No projects yet.', attrs: { role: 'status' } })
  empty.id = 'project-empty'
  nav.append(heading, list, empty)

  const newProject = canCreate
    ? el('button', { class: 'btn-quiet project-new', type: 'button', text: 'New project' })
    : undefined
  newProject && (newProject.id = 'project-new')
  newProject?.addEventListener('click', () => {
    if (signal.aborted || busy) return
    const input = createDialog?.querySelector<HTMLInputElement>('#project-create-name')
    if (input) input.value = ''
    say(createDialog, '', false)
    createDialog?.showModal()
    input?.focus()
  }, { signal })

  const newAgent = el('button', { class: 'btn-quiet project-new', type: 'button', text: 'New Agent' })
  newAgent.id = 'project-new-agent'
  newAgent.addEventListener('click', () => {
    if (signal.aborted || busy) return
    // A new Agent is always a new conversation: no inherited project or mode.
    session.closeNav()
    selected = null
    mode = 'standard'
    stopPolling()
    render()
    void loadHistory()
    prompt.focus()
  }, { signal })

  // New Agent is offered only with the personal Agent grant; a project-only
  // account never sees it, mirroring the mode options in the work surface.
  newAgent.hidden = !canPersonalAgent
  host.replaceChildren(nav, ...(newProject ? [newProject] : []), newAgent)
  host.hidden = false

  const selectButton = (project: Summary) => {
    const item = el('li')
    const button = el('button', { class: 'project-item', type: 'button', text: project.name })
    button.id = `project-item-${project.id}`
    button.dataset.id = project.id
    // An archived or retired project takes no new work; its history stays readable.
    if (project.archived) button.textContent += project.retired ? ' · Unregistered' : ' · Archived'
    item.append(button)
    // File access does not require Agent. Keep this separate from the Chat composer.
    if (canRead && canProjectChat && !canProjectAgent) {
      const files = el('button', { class: 'btn-quiet', type: 'button', text: 'Files',
        attrs: { 'aria-label': `Files for ${project.name}` } })
      files.addEventListener('click', async () => {
        if (busy || signal.aborted) return
        session.closeNav()
        await openProject(project.id)
        if (!signal.aborted && selected?.id === project.id) openFiles()
      })
      item.append(files)
    }
    return item
  }

  const loadProjects = async () => {
    if (!canProjects || signal.aborted) return
    try {
      projects = z.array(projectSummary).parse(await request('projects'))
    } catch {
      if (signal.aborted) return
      projects = []
      empty.textContent = 'Could not load projects.'
      return
    }
    if (signal.aborted) return
    list.replaceChildren(...projects.map(selectButton))
    empty.textContent = 'No projects yet.'
    empty.hidden = projects.length > 0
    // A project that vanished or was retired leaves the selection.
    if (selected && !projects.some(entry => entry.id === selected?.id)) selected = null
    render()
  }

  list.addEventListener('click', event => {
    const id = (event.target as HTMLElement).dataset.id
    if (!id || busy || signal.aborted) return
    session.closeNav()
    void openProject(id)
  }, { signal })

  const openProject = async (id: string) => {
    busy = true
    stopPolling()
    const gen = generation
    render()
    try {
      const detail = projectDetail.parse(await request(`projects/${encodeURIComponent(id)}`))
      if (signal.aborted || gen !== generation) return
      if (detail.id !== id) throw new Error('Unexpected project')
      selected = detail
      // The native mode lock is per conversation; a new one starts in Chat.
      mode = canProjectChat ? 'chat' : 'standard'
      await loadHistory()
    } catch {
      if (!signal.aborted) { selected = null; say(manageDialog, 'Could not open this project.', true) }
    } finally {
      if (!signal.aborted) { busy = false; render() }
    }
  }

  // ---- work surface ---------------------------------------------------------------------------------
  const context = el('p', { class: 'project-context', attrs: { role: 'status' } })
  context.id = 'project-context'
  const chooser = el('div', { class: 'project-chooser', attrs: { role: 'group', 'aria-label': 'Mode' } })
  chooser.id = 'project-chooser'
  const modeLabel = el('label', { class: 'visually-hidden', text: 'Mode' })
  const modeSelect = el('select')
  modeSelect.id = 'project-mode'
  modeLabel.setAttribute('for', modeSelect.id)
  modeSelect.addEventListener('change', () => {
    if (signal.aborted || busy || running || workId) return
    mode = modeSelect.value === 'standard' ? 'standard' : 'chat'
    render()
  }, { signal })
  const resetButton = el('button', { class: 'btn-quiet', type: 'button', text: 'New chat' })
  resetButton.id = 'project-new-chat'
  const history = el('select', { attrs: { id: 'work-history', 'aria-label': 'Conversation' } })
  const loadHistory = async () => {
    const gen = generation
    history.replaceChildren(el('option', { text: 'New conversation', attrs: { value: '' } }))
    try {
      const items = z.array(workItem).parse(await request(selected ? `projects/${selected.id}/work` : 'work'))
      if (signal.aborted || gen !== generation) return
      for (const item of items) {
        const label = `${item.mode === 'chat' ? 'Chat' : 'Agent'} · ${item.id.slice(0, 8)}${item.writer ? '' : ' · read only'}`
        history.append(el('option', { text: label, attrs: { value: item.id } }))
      }
      history.value = workId ?? ''
    } catch {
      if (!signal.aborted && gen === generation) say(null, 'Could not load conversation history.', true)
    }
  }
  history.addEventListener('change', () => {
    if (busy) return
    stopPolling()
    workId = history.value || null
    mode = selected && canProjectChat ? 'chat' : 'standard'
    writer = !workId
    render()
    if (workId) void poll()
  }, { signal })
  resetButton.hidden = !canPersonalChat
  chooser.append(modeLabel, modeSelect, history, resetButton)

  const transcript = el('div', { class: 'project-transcript', attrs: { role: 'region', 'aria-label': 'Agent conversation', 'aria-live': 'polite' } })
  transcript.id = 'project-transcript'
  transcript.hidden = true
  const workEmpty = el('p', { class: 'project-empty' })
  workEmpty.id = 'project-work-empty'
  workEmpty.textContent = 'Local test model. Project instructions and command execution are unavailable.'

  const tools = el('div', { class: 'project-tools' })
  tools.id = 'project-tools'
  const manageButton = el('button', { class: 'btn-quiet', type: 'button', text: 'Manage' })
  manageButton.id = 'project-manage-open'
  manageButton.hidden = true
  manageButton.addEventListener('click', () => {
    if (!selected?.manage || signal.aborted) return
    renderManage()
    say(manageDialog, '', false)
    manageDialog.showModal()
  }, { signal })
  const filesButton = canRead ? el('button', { class: 'btn-quiet', type: 'button', text: 'Files' }) : undefined
  filesButton && (filesButton.id = 'project-files-open')
  const openFiles = () => {
    if (!selected || signal.aborted) return
    filesList.replaceChildren()
    if (uploadForm) uploadForm.hidden = selected.archived
    filesDialog?.showModal()
    void loadFiles()
  }
  filesButton?.addEventListener('click', openFiles, { signal })
  tools.append(manageButton, ...(filesButton ? [filesButton] : []))

  const workStatus = el('p', { class: 'project-status', attrs: { id: 'project-status', role: 'status' } })
  const prompt = el('textarea')
  prompt.id = 'project-message'
  prompt.setAttribute('rows', '1')
  prompt.setAttribute('maxlength', '4096')
  prompt.setAttribute('enterkeyhint', 'send')
  prompt.setAttribute('spellcheck', 'false')
  prompt.setAttribute('aria-label', 'Message')
  const send = el('button', { class: 'btn-primary', type: 'submit', text: 'Send' })
  prompt.addEventListener('input', () => { send.disabled = prompt.disabled || !prompt.value.trim() }, { signal })
  send.id = 'project-send'
  const stop = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Stop' })
  stop.id = 'project-stop'
  stop.hidden = true
  const artifact = el('button', { class: 'btn-quiet', type: 'button', text: 'Save answer to files' })
  artifact.id = 'project-artifact'
  artifact.hidden = true
  artifact.addEventListener('click', () => void saveArtifactAction(), { signal })
  const composer = el('form', { class: 'project-composer', attrs: { autocomplete: 'off' } })
  composer.id = 'project-composer'
  composer.append(workStatus, prompt, send, stop, artifact)
  composer.addEventListener('submit', event => { event.preventDefault(); void submit() }, { signal })
  prompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void submit() }
  }, { signal })
  stop.addEventListener('click', () => {
    if (signal.aborted || !workId || !attempt || !running) return
    stop.disabled = true
    void request(cancelPath(), { attempt }).catch(() => {
      if (signal.aborted || !running) return
      say(null, 'Stop not confirmed. Check this turn.', true)
    })
  }, { signal })

  const work = el('section', { class: 'project-work', attrs: { 'aria-label': 'Agent work' } })
  work.id = 'project-work'
  work.append(context, chooser, tools, workEmpty, transcript, composer)
  document.getElementById('main')!.append(work)

  // One send route for both scopes: the server resolves the scope from the
  // body, and a personal Agent simply omits the project field. Reading,
  // answering and cancelling are conversation-bound under /work/:id.
  const sendPath = () => workId ? `work/${workId}/messages` : 'work'
  const watchPath = () => workId ? `work/${encodeURIComponent(workId)}` : 'work'
  const cancelPath = () => workId ? `work/${encodeURIComponent(workId)}/cancel` : 'work'
  const answerPath = () => workId ? `work/${encodeURIComponent(workId)}/answer` : 'work'

  const render = () => {
    for (const child of list.children) {
      const button = (child as HTMLElement).firstElementChild as HTMLElement | null
      if (!button) continue
      if (selected && button.dataset.id === selected.id) button.setAttribute('aria-current', 'true')
      else button.removeAttribute('aria-current')
    }
    const project = selected
    work.hidden = !project && mode === 'chat'
    const live = project ? !project.archived && !project.retired : canPersonalAgent
    context.textContent = project
      ? `${project.name} · ${!live ? 'Archived' : !canProjectChat && !canProjectAgent ? 'Project' : mode === 'standard' ? 'Agent' : 'Chat'}`
      : mode === 'standard' ? 'Personal Agent · Standard' : 'Personal Chat'
    // Only real, authorized modes are offered; a locked conversation keeps its mode.
    const options: Mode[] = project
      ? ([canProjectChat && 'chat', canProjectAgent && 'standard'].filter(Boolean) as Mode[])
      : ['standard']
    modeSelect.hidden = options.length < 2
    modeSelect.replaceChildren(...options.map(value =>
      el('option', { text: value === 'standard' ? 'Agent' : 'Chat', attrs: { value } })))
    modeSelect.value = mode
    modeSelect.disabled = !!workId || running || busy || !live
    history.disabled = busy
    tools.hidden = !project
    manageButton.hidden = !project?.manage
    if (filesButton) filesButton.hidden = !project || mode === 'chat'
    history.hidden = composer.hidden = !options.length
    const blocked = busy || !live || running || !writer || !options.includes(mode)
    prompt.disabled = blocked
    send.disabled = blocked || !prompt.value.trim()
    stop.hidden = !running || !writer
    stop.disabled = !attempt
    send.hidden = running
    transcript.hidden = !workId
    workEmpty.hidden = !!workId
    // An artifact may only be saved from a completed turn in a live project.
    artifact.hidden = !project || !live || !workId || running || !attempt || mode !== 'standard' || !canWrite || !writer || !completed
  }

  // ---- work polling ----------------------------------------------------------------------------------
  const article = (role: 'user' | 'assistant', text: string, draft: boolean) => {
    const node = el('article', { class: `${role}${draft ? ' draft' : ''}` })
    node.append(el('h2', { text: role === 'user' ? 'You' : 'Stillroom' }))
    const body = el('div')
    if (role === 'assistant') body.append(markdown(text))
    else body.textContent = text
    node.append(body)
    return node
  }

  const renderView = (view: View) => {
    attempt = view.attempt
    mode = view.mode
    writer = view.writer && view.status !== 'failed'
    completed = view.status === 'completed'
    running = view.status === 'running'
    say(null, running ? 'Working…' : completed ? '' : view.status === 'aborted' ? 'Stopped.' : 'This turn failed.', view.status === 'failed')
    transcript.replaceChildren()
    for (const message of view.messages) transcript.append(article(message.role, message.text, false))
    if (view.draft !== '') transcript.append(article('assistant', view.draft, true))
    const pending = view.pending
    // Only the bound writer sees an actionable request; a reader never answers.
    if (pending && view.writer) {
      if (answerDialog.dataset.request !== pending.request) {
        answerForm.reset()
        answerDialog.dataset.request = pending.request
        answerDialog.dataset.action = pending.action
        renderAnswer(pending.action)
        if (!answerDialog.open) answerDialog.showModal()
      }
    } else if (answerDialog.open) answerDialog.close()
    render()
  }

  const poll = async () => {
    clearTimeout(timer)
    if (!workId || signal.aborted) return
    const gen = generation
    const id = workId
    try {
      const view = workView.parse(await request(watchPath()))
      if (signal.aborted || gen !== generation) return
      if (view.id !== id || view.project !== (selected?.id ?? null)) throw new Error('Wrong conversation')
      renderView(view)
      if (view.status === 'running') timer = window.setTimeout(() => void poll(), POLL_MS)
    } catch {
      if (signal.aborted || gen !== generation) return
      // Another session holds the writer, or access changed: stop and say so.
      stopPolling()
      writer = false
      render()
      say(null, 'Not updated. Reload to check this conversation.', true)
    }
  }

  const submit = async () => {
    if (busy || running || prompt.disabled || signal.aborted) return
    const text = prompt.value.trim()
    if (!text) return
    busy = true
    render()
    const gen = generation
    const chosen = mode
    const target = selected?.id
    try {
      const receipt = workReceipt.parse(await request(sendPath(), workSend.parse({
        mode: chosen, ...(target ? { project: target } : {}), key: crypto.randomUUID(), text,
      })))
      if (signal.aborted || gen !== generation) return
      const created = !workId
      workId = receipt.id
      attempt = receipt.attempt
      prompt.value = ''
      running = true
      render()
      if (created) void loadHistory()
      void poll()
    } catch {
      if (signal.aborted || gen !== generation) return
      say(null, 'Send not confirmed. Check this conversation before retrying.', true)
    } finally {
      if (!signal.aborted) { busy = false; render() }
    }
  }

  // ---- answers -------------------------------------------------------------------------------------------
  const questionField = el('div', { class: 'project-answer-options' })
  questionField.id = 'project-answer-question'
  const approvalField = el('div', { class: 'project-answer-options' })
  approvalField.id = 'project-answer-approval'
  for (const [value, label] of [['upper', 'Use uppercase'], ['lower', 'Use lowercase']] as const) {
    const input = el('input', { type: 'radio', attrs: { name: 'project-answer-value', value } })
    input.id = `project-answer-${value}`
    const item = el('label', { class: 'project-check' })
    item.htmlFor = input.id
    item.append(input, document.createTextNode(label))
    questionField.append(item)
  }
  questionField.addEventListener('change', event => {
    const value = (event.target as HTMLInputElement).value
    if (value === 'upper' || value === 'lower') void sendAnswer(value)
  }, { signal })
  for (const [value, label] of [['allow', 'Allow'], ['deny', 'Deny']] as const) {
    const button = el('button', {
      class: value === 'deny' ? 'btn-quiet danger' : 'btn-primary', type: 'button', text: label,
    })
    button.id = `project-answer-${value}`
    button.addEventListener('click', () => void sendAnswer(value), { signal })
    approvalField.append(button)
  }
  const answerForm = el('form', { class: 'project-answer' })
  answerForm.id = 'project-answer-form'
  answerForm.append(questionField, approvalField)
  answerForm.addEventListener('submit', event => event.preventDefault(), { signal })
  answerDialog.append(answerForm)

  const renderAnswer = (action: 'question' | 'approval') => {
    questionField.hidden = action !== 'question'
    approvalField.hidden = action !== 'approval'
    const status = answerDialog.querySelector<HTMLElement>('#work-answer-status')
    if (status) status.textContent = action === 'approval'
      ? 'Allow format_note to change the letter case of this note once? No file will be written. Answer within 10 seconds.'
      : 'Which letter case should format_note use? Answer within 10 seconds.'
  }

  const sendAnswer = async (value: Choice) => {
    const action = answerDialog.dataset.action
    const req = answerDialog.dataset.request
    if (!action || !req || !workId || signal.aborted) return
    try {
      await request(answerPath(), answer.parse({ attempt, request: req, action, value }))
    } catch {
      if (!signal.aborted) say(answerDialog, 'Answer not confirmed. This request may have expired.', true)
      return
    }
    if (answerDialog.dataset.request === req) answerDialog.close()
  }

  // ---- files ------------------------------------------------------------------------------------------------
  const filesList = el('ul', { class: 'project-files', attrs: { 'aria-label': 'Files' } })
  filesList.id = 'project-files-list'
  const uploadName = el('input', { type: 'text', attrs: { maxlength: '80', placeholder: 'name.txt', spellcheck: 'false', 'aria-label': 'File name' } })
  uploadName.id = 'project-upload-name'
  const uploadText = el('textarea', { attrs: { rows: '3', maxlength: '8192', 'aria-label': 'File text' } })
  uploadText.id = 'project-upload-text'
  const uploadForm = canWrite
    ? el('form', { class: 'project-upload', attrs: { autocomplete: 'off' } })
    : undefined
  uploadForm?.append(uploadName, uploadText, el('button', { class: 'btn-primary', type: 'submit', text: 'Upload' }))
  uploadForm?.addEventListener('submit', event => {
    event.preventDefault()
    void putFile(uploadName.value, uploadText.value)
  }, { signal })
  filesDialog?.append(filesList, ...(uploadForm ? [uploadForm] : []))

  // Refresh after writes; submit only the version the user has seen.
  const refreshDetail = async (id: string) => {
    try {
      const detail = projectDetail.parse(await request(`projects/${encodeURIComponent(id)}`))
      if (!signal.aborted && detail.id === id && selected?.id === id) selected = detail
    } catch { /* the list reload reports the failure */ }
  }

  const loadFiles = async () => {
    if (!filesDialog || !selected || !canRead || signal.aborted) return
    const id = selected.id
    try {
      const entries = z.array(fileEntry).parse(await request(`projects/${encodeURIComponent(id)}/files`))
      if (signal.aborted || selected?.id !== id) return
      filesList.replaceChildren()
      if (entries.length === 0) filesList.append(el('li', { class: 'project-empty', text: 'No files yet.' }))
      for (const entry of entries) {
        const item = el('li', { class: 'project-row' })
        const open = el('button', { class: 'btn-quiet', type: 'button', text: entry.name })
        open.id = `project-file-${entry.id}`
        open.addEventListener('click', () => void viewFile(id, entry), { signal })
        item.append(open, el('span', { class: 'project-bytes', text: `${entry.bytes} B` }))
        if (entry.artifact) item.append(el('span', { class: 'project-tag', text: 'artifact' }))
        if (entry.canDelete) {
          const remove = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Delete' })
          remove.addEventListener('click', () => void deleteFile(id, entry), { signal })
          item.append(remove)
        }
        filesList.append(item)
      }
      say(filesDialog, '', false)
    } catch {
      if (!signal.aborted) say(filesDialog, 'Could not load files.', true)
    }
  }

  const viewFile = async (id: string, entry: Entry) => {
    try {
      const value = download.parse(await request(`projects/${encodeURIComponent(id)}/files/${encodeURIComponent(entry.id)}`))
      if (signal.aborted || selected?.id !== id) return
      filesList.replaceChildren()
      const item = el('li')
      item.append(el('h3', { text: value.name }), el('pre', { text: value.text }))
      const back = el('button', { class: 'btn-quiet', type: 'button', text: 'Back to files' })
      back.addEventListener('click', () => void loadFiles(), { signal })
      item.append(back)
      filesList.append(item)
    } catch {
      if (!signal.aborted) say(filesDialog, 'Could not read this file.', true)
    }
  }

  const putFile = async (name: string, text: string) => {
    if (!selected || !canWrite || signal.aborted) return
    const id = selected.id
    if (!FILE_NAME.test(name)) { say(filesDialog, 'Use a flat .txt name of 1–80 characters.', true); return }
    try {
      await request(`projects/${encodeURIComponent(id)}/files`, upload.parse({ version: selected.version, name, text }))
      if (signal.aborted || selected?.id !== id) return
      uploadName.value = uploadText.value = ''
      await refreshDetail(id)
      await loadFiles()
    } catch {
      if (!signal.aborted) say(filesDialog, 'Upload not confirmed. Check the file list.', true)
    }
  }

  const deleteFile = async (id: string, entry: Entry) => {
    if (!selected || signal.aborted) return
    try {
      await request(`projects/${encodeURIComponent(id)}/files/${encodeURIComponent(entry.id)}`,
        removeFile.parse({ version: selected.version, confirm: entry.id }))
      if (signal.aborted || selected?.id !== id) return
      await refreshDetail(id)
      await loadFiles()
    } catch {
      if (!signal.aborted) say(filesDialog, 'Delete not confirmed. Check the file list.', true)
    }
  }

  // Saving the last completed answer is an explicit user action, never an
  // automatic export; the server decides what the conversation may release.
  const saveArtifactAction = async () => {
    const project = selected
    if (!project || !workId || !attempt || signal.aborted || busy) return
    busy = true
    render()
    try {
      await request(`projects/${encodeURIComponent(project.id)}/artifacts`, saveArtifact.parse({
        version: project.version, name: `answer-${attempt}.txt`, conversation: workId, attempt,
      }))
      if (signal.aborted || selected?.id !== project.id) return
      await refreshDetail(project.id)
      if (filesDialog?.open) await loadFiles()
      say(null, 'Saved to the project files.', false)
    } catch {
      if (!signal.aborted) say(null, 'The answer could not be saved to the project.', true)
    } finally {
      if (!signal.aborted) { busy = false; render() }
    }
  }

  // ---- management ------------------------------------------------------------------------------------------
  const renameInput = el('input', { type: 'text', attrs: { maxlength: '64', 'aria-label': 'Project name', spellcheck: 'false' } })
  renameInput.id = 'project-manage-name'
  const archiveButton = el('button', { class: 'btn-quiet', type: 'button', text: 'Archive' })
  archiveButton.id = 'project-manage-archive'
  const memberList = el('ul', { class: 'project-members', attrs: { 'aria-label': 'Members' } })
  memberList.id = 'project-manage-members'
  const memberInput = el('input', { type: 'text', attrs: { maxlength: '64', placeholder: 'user key', spellcheck: 'false', autocapitalize: 'none', 'aria-label': 'Member user key' } })
  memberInput.id = 'project-manage-member'
  const addMember = el('button', { class: 'btn-quiet', type: 'button', text: 'Add member' })
  addMember.id = 'project-manage-add'
  const unregister = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Unregister workspace' })
  unregister.id = 'project-manage-unregister'
  const removeProject = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Delete project' })
  removeProject.id = 'project-manage-delete'
  const keyButton = el('button', { class: 'btn-quiet', type: 'button', text: 'Show your user key' })
  keyButton.id = 'project-manage-key'
  const manageForm = el('form', { class: 'project-manage' })
  manageForm.id = 'project-manage-form'
  manageForm.append(
    el('label', { class: 'project-field-label', text: 'Name' }), renameInput, archiveButton,
    el('h3', { class: 'project-section', text: 'Members' }), memberList, memberInput, addMember,
    el('h3', { class: 'project-section', text: 'Workspace' }), unregister, removeProject,
    el('p', { class: 'project-note', text: 'Project instructions are not supported. Share context in a message.' }),
  )
  nav.append(keyButton)
  manageForm.addEventListener('submit', event => event.preventDefault(), { signal })
  manageDialog.append(manageForm)

  const change = async (id: string, cmd: z.infer<typeof projectChange>) => {
    busy = true
    render()
    try {
      const result = projectSummary.nullable().parse(await request(`projects/${id}`, projectChange.parse(cmd)))
      if (signal.aborted) return
      // A confirmed delete returns null; the selection never survives it.
      if (result === null) { manageDialog.close(); clearProject() }
      else await refreshDetail(id)
      await loadProjects()
      if (manageDialog.open) renderManage()
      if (!signal.aborted) say(manageDialog, '', false)
    } catch {
      if (!signal.aborted) say(manageDialog, 'Change not confirmed. Reload the project to check.', true)
    } finally {
      if (!signal.aborted) { busy = false; render() }
    }
  }

  const renderManage = () => {
    if (!selected?.manage) return
    renameInput.value = selected.name
    renameInput.disabled = selected.retired
    archiveButton.textContent = selected.archived ? 'Restore' : 'Archive'
    archiveButton.disabled = selected.retired
    memberList.replaceChildren()
    for (const user of selected.members) {
      const item = el('li', { class: 'project-row' })
      item.append(el('span', { text: user }))
      const remove = el('button', { class: 'btn-quiet danger', type: 'button', text: 'Remove' })
      remove.dataset.remove = user
      item.append(remove)
      memberList.append(item)
    }
    // Unregistering is only offered on an archived, still-registered project.
    unregister.hidden = !selected.archived || selected.retired
    removeProject.hidden = !selected.retired
    addMember.disabled = memberInput.disabled = selected.archived
  }

  renameInput.addEventListener('change', () => {
    if (!selected?.manage || signal.aborted) return
    const value = renameInput.value.trim()
    if (!NAME.test(value)) { say(manageDialog, 'Enter a name of 1–64 characters.', true); return }
    void change(selected.id, { kind: 'rename', version: selected.version, name: value })
  }, { signal })
  archiveButton.addEventListener('click', () => {
    if (!selected?.manage || signal.aborted) return
    void change(selected.id, { kind: 'archive', version: selected.version, archived: !selected.archived })
  }, { signal })
  addMember.addEventListener('click', () => {
    if (!selected?.manage || signal.aborted) return
    const user = memberInput.value.trim()
    if (!USER_KEY.test(user)) { say(manageDialog, 'Enter the member’s 43-character user key.', true); return }
    void change(selected.id, { kind: 'member', version: selected.version, user, add: true })
  }, { signal })
  memberList.addEventListener('click', event => {
    const user = (event.target as HTMLElement).dataset.remove
    if (!user || !selected?.manage || signal.aborted) return
    void change(selected.id, { kind: 'member', version: selected.version, user, add: false })
  }, { signal })
  unregister.addEventListener('click', () => {
    if (!selected?.manage || signal.aborted) return
    if (!confirm('Permanently unregister this workspace? History and files will remain read-only.')) return
    void change(selected.id, { kind: 'unregister', version: selected.version, confirm: selected.id })
  }, { signal })
  removeProject.addEventListener('click', () => {
    if (!selected?.manage || signal.aborted) return
    if (!confirm('Remove project access for all members? Server records will be retained.')) return
    void change(selected.id, { kind: 'delete', version: selected.version, confirm: selected.id })
  }, { signal })

  // ---- user key ------------------------------------------------------------------------------------------------
  const keyValue = el('p', { class: 'project-key', attrs: { id: 'user-key-value', role: 'status' } })
  keyDialog.append(keyValue, el('p', { class: 'project-note', text: 'Share this key with the project owner to be added as a member.' }))
  keyButton.addEventListener('click', () => {
    if (signal.aborted) return
    keyValue.textContent = userKey || 'Loading…'
    say(keyDialog, '', false)
    keyDialog.showModal()
    if (userKey) return
    void (async () => {
      try {
        // The server's me response also carries name and csrf; only the opaque
        // user key is read here, so extra keys are ignored rather than rejected.
        const value = z.object({ user: z.string() }).parse(await request('me'))
        if (signal.aborted) return
        userKey = value.user
        keyValue.textContent = userKey
      } catch {
        if (!signal.aborted) { keyValue.textContent = 'Could not load your user key.'; say(keyDialog, '', true) }
      }
    })()
  }, { signal })

  // ---- create ----------------------------------------------------------------------------------------------------
  if (createDialog) {
    const form = el('form', { class: 'project-create' })
    form.id = 'project-create-form'
    const input = el('input', { type: 'text', attrs: { id: 'project-create-name', maxlength: '64', 'aria-label': 'Project name', spellcheck: 'false' } })
    form.append(el('label', { class: 'project-field-label', text: 'Name' }), input,
      el('button', { class: 'btn-primary', type: 'submit', text: 'Create' }))
    createDialog.append(form)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (signal.aborted || busy) return
      const name = input.value.trim()
      if (!NAME.test(name)) { say(createDialog, 'Enter a name of 1–64 characters.', true); return }
      busy = true
      try {
        const created = projectSummary.parse(await request('projects', projectCreate.parse({ name })))
        if (signal.aborted) return
        createDialog.close()
        session.closeNav()
        await loadProjects()
        if (!signal.aborted) await openProject(created.id)
      } catch {
        if (!signal.aborted) say(createDialog, 'Could not create the project.', true)
      } finally {
        if (!signal.aborted) busy = false
      }
    }, { signal })
  }

  // ---- New chat integration -----------------------------------------------------------------------------------------
  // An explicit New chat from inside this panel closes the dialogs and uses the
  // existing shell button, the only path that resets personal Chat. Without the
  // personal Chat grants nothing is clicked: the panel only clears its own
  // selection, because a project or Agent run must never become a personal chat.
  const newChat = document.getElementById('new-chat') as HTMLButtonElement | null
  const clearProject = () => {
    for (const dialog of dialogs) if (dialog.open) dialog.close()
    stopPolling()
    selected = null
    mode = 'chat'
    render()
  }
  resetButton.addEventListener('click', () => {
    if (signal.aborted) return
    if (canPersonalChat && newChat && !newChat.disabled) newChat.click()
  }, { signal })
  // The shell's own New chat must also clear a project selection.
  newChat?.addEventListener('click', () => { if (!signal.aborted) clearProject() }, { signal })

  document.getElementById('history')?.addEventListener('click', event => {
    if ((event.target as Element).closest('button')) clearProject()
  }, { signal })
  // ---- boot -----------------------------------------------------------------------------------------------------------
  render()
  if (canProjects) void loadProjects()
  else {
    // Never show an empty Projects heading to an account without the grants.
    nav.hidden = true
    if (newProject) newProject.hidden = true
  }

  signal.addEventListener('abort', () => {
    generation += 1
    clearTimeout(timer)
    for (const dialog of dialogs) { if (dialog.open) dialog.close(); dialog.remove() }
    host.replaceChildren()
    host.hidden = true
    work.remove()
    projects = []
    selected = null
    userKey = ''
  }, { once: true })
}
