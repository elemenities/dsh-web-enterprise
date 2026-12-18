// One server assignment per isolated Cordis worker: a registry mutation
// or one session. The controller selects the store, preset and native IDs.
// Only detached snapshots and single-use interaction handles leave stdio.
import { createInterface } from 'node:readline'
import { freezeMessage, MessageId } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-app-boot'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { standard } from './standard.js'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { Snapshot } from '../contracts/chat.js'
import { Projection, PromptProof } from './projection.js'
import { verifyIsolation } from './isolation.js'

const CWD = '/state/work'
const PAGE = 64
const LIMIT = 4096
const MAX_TEXT = 4096
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMPORARY = process.env.M27_TEMPORARY === '1'
// Inbound wire frames are strict: exact key sets only, no extra fields.
type Wire =
  | { kind: 'open' }
  | { kind: 'prompt'; text: string; messageId: string }
  | { kind: 'cancel' }
  | { kind: 'answer'; request: string; action: 'question' | 'approval'; value: string }
// Outbound frames carry only contract snapshots; errors carry no content.
type Out =
  | { kind: 'ready'; session: string }
  | { kind: 'managed'; workspace: string }
  | { kind: 'interaction'; request: string; action: 'question' | 'approval' }
  | { kind: 'opened' | 'live' | 'final'; view: Snapshot }
  | { kind: 'error' }
// Transient frame shape used only between the event hook and the frozen
// projection; never leaves this module.
type EventFrame = { method: 'session.event'; params: { event: unknown } }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function send(frame: Out): void {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

export const name = 'enterprise-chat-worker'
export const inject = ['agents', 'agentPresets', 'sessionPersistence', 'workspaceRegistry', 'llm', 'appReady',
  'tools', 'approval', 'userQuestions']

export function apply(ctx: Context): void {
  const raw = process.env.ENTERPRISE_SESSION
  const assignment = process.env.ENTERPRISE_OPERATION
  const recovery = process.env.ENTERPRISE_RECOVERY
  const mode = process.env.M26_MODE
  const registration = process.env.ENTERPRISE_WORKSPACE
  const title = process.env.ENTERPRISE_TITLE
  const management = assignment === 'register' || assignment === 'rename' || assignment === 'unregister'
  if (!raw || !UUID.test(raw) || !registration || (mode !== 'chat' && mode !== 'standard') ||
      (!management && assignment !== 'create' && assignment !== 'resume' && assignment !== 'history') ||
      (assignment === 'register' ? registration !== 'new' : !UUID.test(registration) &&
        (management || (registration !== 'personal' && !(registration === 'retired' && assignment === 'history')))) ||
      (recovery !== undefined && (assignment !== 'history' || registration !== 'personal' || mode !== 'chat' || !UUID.test(recovery))) ||
      (TEMPORARY && (mode !== 'chat' || registration !== 'personal' || assignment !== 'create' || recovery))) {
    throw new Error('worker assignment invalid')
  }
  const preset = mode
  const workspace = registration
  const session = SessionId(raw)
  const interaction = preset === 'standard' ? standard(ctx, session, send) : undefined
  ctx.on('llm/stream', (options, next) => {
    const tools = options.tools ?? []
    if (options.provider !== 'm24' || options.model !== 'local' ||
        (interaction ? tools.length !== 1 || tools[0]?.name !== 'format_note' : tools.length !== 0)) {
      throw new Error('request refused')
    }
    return next()
  })

  const projection = new Projection(preset)
  let handle: AgentHandle | undefined
  let phase: 'waiting' | 'opening' | 'idle' | 'turn' | 'settling' | 'done' = 'waiting'
  let replaying = false
  // Live frames observed while the cold replay holds the drain are applied
  // after it, so resume-seeded records are never missed or double-applied.
  const buffered: { method: 'session.event'; params: { event: unknown } }[] = []

  // One boot, one assignment: the handle is bound once and disposed only on
  // a failed attach or clean EOF. Selection is verified before any preset is
  // mounted and again after attach, exactly as the M24 service did.
  function verifySelection(agent: Agent): void {
    const route = agent.model.current()
    if (agent.session.id !== session || agent.session.header.cwd !== CWD ||
        ctx.agentPresets.presetForSession(agent.session) !== preset ||
        route?.provider !== 'm24' || route.model !== 'local') {
      throw new Error('selection refused')
    }
  }

  const setup = async (agentCtx: Context, agent: Agent): Promise<void> => {
    verifySelection(agent)
    await ctx.agentPresets.mount(agentCtx, preset)
    interaction?.attach(agentCtx, agent)
  }

  // Cold, bounded, contiguous replay of this session only. Pages of 64 up to
  // 4096 events; any gap, overflow, foreign header or suspect frame refuses.
  async function replay(target: Projection, promptId?: string): Promise<void> {
    const reader = await ctx.sessionPersistence.open(session, 'read')
    try {
      const header = reader.header
      if (header.id !== session || header.agentPreset !== preset || header.cwd !== CWD ||
          header.origin || header.isSeeded || header.parentSession) {
        throw new Error('history refused')
      }
      let offset = 0
      const proof = promptId ? new PromptProof(promptId) : undefined
      let recovered = false
      let completed = false
      for (;;) {
        const { events } = await reader.read(offset, PAGE)
        if (events.length > PAGE) throw new Error('page refused')
        for (const event of events) {
          if (event.seq !== offset) throw new Error('sequence gap')
          if (offset >= LIMIT) throw new Error('history limit')
          if (recovery && event.type === 'user/message' && event.data.source.kind === 'user') {
            recovered = event.data.id === recovery
            completed = false
          }
          if (recovered && event.type === 'turn/end') {
            completed = event.data.reason.kind === 'completed'
            recovered = false
          }
          proof?.observe(event)
          target.push({ method: 'session.event', params: { event } })
          offset += 1
        }
        if (events.length < PAGE) break
      }
      proof?.verify()
      if (recovery && !completed) target.fail()
    } finally {
      await reader.close()
    }
  }

  async function runOpen(): Promise<void> {
    if (phase !== 'waiting') throw new Error('phase')
    phase = 'opening'
    const registry = ctx.workspaceRegistry
    const entries = registry.list()
    const project = entries[0]
    if (UUID.test(workspace)) {
      if (entries.length !== 1 || !project || project.id !== workspace || project.path !== CWD) throw new Error('wrong registration')
    } else if (entries.length) throw new Error('unexpected registration')
    if (management) {
      if (!title || title.length > 64) throw new Error('invalid title')
      let id: string
      if (assignment === 'register') id = (await registry.create(CWD, title)).id
      else {
        if (!project) throw new Error('missing registration')
        id = project.id
        if (assignment === 'rename') await project.setTitle(title)
        else if (!await registry.delete(WorkspaceId(id))) throw new Error('unregister refused')
      }
      phase = 'done'
      send({ kind: 'managed', workspace: id })
      return
    }
    if (project && project.sessionIds.includes(session) !== (assignment !== 'create')) throw new Error('session mismatch')
    replaying = true
    try {
      if (assignment !== 'history') {
        const existing = await ctx.sessionPersistence.stat(session)
        if (assignment === 'create') {
          if (existing) throw new Error('conflict')
        } else if (!existing || existing.header.origin === 'subagent' || existing.header.cwd !== CWD) {
          throw new Error('invalid resume')
        }
        const next = assignment === 'create'
          ? await ctx.agents.create({
              sessionId: session,
              meta: { cwd: CWD, agentPreset: preset },
              agentOptions: { provider: 'm24', model: 'local' },
              setup,
            })
          : await ctx.agents.resume({
              resumeSessionId: session,
              agentOptions: { provider: 'm24', model: 'local' },
              setup,
            })
        try {
          verifySelection(next.agent)
          if (ctx.agentPresets.composedPreset(next.agent.ctx) !== preset) throw new Error('composition refused')
          await ctx.sessionPersistence.flush()
          if (project && assignment === 'create') await project.attachSession(session)
        } catch (error) {
          try { await next.dispose() } catch { /* the original refusal stands */ }
          throw error
        }
        handle = next
      }
      if (project ? !project.sessionIds.includes(session) : registry.list().length) throw new Error('unexpected workspace')
      await replay(projection)
      for (const frame of buffered) projection.push(frame)
      buffered.length = 0
      replaying = false
      phase = 'idle'
      send({ kind: 'opened', view: projection.snapshot() })
    } finally {
      replaying = false
    }
  }

  let promptId: string
  function runPrompt(text: string, messageId: string): void {
    if (phase !== 'idle' || assignment === 'history') throw new Error('phase')
    if (!UUID.test(messageId)) throw new Error('messageId')
    if (!text.trim() || text.length > MAX_TEXT) throw new Error('text')
    const agent = handle?.agent
    if (!agent || agent.status !== 'idle') throw new Error('agent')
    verifySelection(agent)
    promptId = messageId
    promptFlushed = undefined
    projection.begin()
    phase = 'turn'
    agent.followup(freezeMessage({
      id: MessageId(messageId), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
    }))
  }

  function runCancel(): void {
    if (phase !== 'turn' || !handle) throw new Error('phase')
    // Cancellation never queues behind the turn on the input side; the
    // terminal arrives through the event feed and closes the turn durably.
    handle.agent.cancel({ kind: 'user' })
  }

  // Idle plus flush, then a second cold replay compared against the live
  // projection. The durable view is sent only after that verification holds.
  async function finish(): Promise<void> {
    if (phase !== 'turn') return
    phase = 'settling'
    try {
      await handle?.agent.whenIdle()
      await ctx.sessionPersistence.flush()
      const durable = new Projection(preset)
      await replay(durable, promptId)
      const live = projection.snapshot()
      const verified = durable.snapshot()
      if (verified.status !== live.status || verified.cursor !== live.cursor ||
          JSON.stringify(verified.messages) !== JSON.stringify(live.messages)) {
        throw new Error('durable mismatch')
      }
      phase = TEMPORARY ? 'idle' : 'done'
      send({ kind: 'final', view: verified })
    } catch {
      fail()
    }
  }

  function fail(): void {
    send({ kind: 'error' })
    // A turn that failed mid-flight is terminal; earlier phases leave the
    // assignment retryable only as the controller decides.
    if (phase === 'turn' || phase === 'settling') {
      projection.fail()
      phase = 'done'
    }
  }

  ctx.on('session/event', (current, event) => {
    if (current?.id !== session) return
    const frame: EventFrame = { method: 'session.event', params: { event } }
    if (replaying) {
      buffered.push(frame)
      return
    }
    try {
      projection.push(frame)
      if (isObject(event) && event.type === 'turn/end') {
        // A terminal closes the turn; the projection decides completed,
        // aborted or failed. The durable view is verified before 'final'.
        void finish().catch(fail)
      }
    } catch {
      fail()
    }
  })

  // A visible first delta must not outrun the durable user message. Do not
  // persist transient assistant text, or send a late draft after settlement.
  let promptFlushed: Promise<void> | undefined
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent !== handle?.agent) return
    if (!isObject(frame) || frame.type !== 'chunk') return
    const chunk = frame.chunk
    if (!isObject(chunk) || chunk.type !== 'text-delta' || typeof chunk.text !== 'string') return
    try {
      projection.push({ method: 'delta', params: { text: chunk.text } })
      if (phase === 'turn') {
        promptFlushed ??= ctx.sessionPersistence.flush()
        const view = projection.snapshot()
        void promptFlushed.then(() => {
          if (phase === 'turn') send({ kind: 'live', view })
        }, fail)
      }
    } catch {
      fail()
    }
  })

  ctx.effect(() => {
    if (!ctx.appReady) throw new Error('missing launcher readiness')
    verifyIsolation()
    const input = createInterface({ input: process.stdin, terminal: false })
    input.on('line', line => {
      const frame = parse(line)
      if (!frame) {
        send({ kind: 'error' })
        return
      }
      switch (frame.kind) {
        case 'open':
          void runOpen().catch(fail)
          break
        case 'prompt':
          try { runPrompt(frame.text, frame.messageId) } catch { fail() }
          break
        case 'answer':
          try {
            if (!interaction || phase !== 'turn') throw new Error('no pending request')
            interaction.answer(frame)
          } catch { fail() }
          break
        case 'cancel':
          try { runCancel() } catch { fail() }
          break
      }
    })
    // EOF exits cleanly like M24: stop serving, release the handle, let the
    // event loop drain.
    input.on('close', () => {
      phase = 'done'
      const current = handle
      handle = undefined
      void (async () => {
        try { await current?.dispose() } catch { /* clean exit stands */ }
      })()
    })
    const off = ctx.appReady.onReady(() => send({ kind: 'ready', session }))
    return () => {
      off()
      input.close()
    }
  }, 'enterprise: private chat worker stdio')
}

function parse(line: string): Wire | undefined {
  let value: unknown
  try { value = JSON.parse(line) } catch { return undefined }
  if (!isObject(value)) return undefined
  const kind = value.kind
  if (kind === 'open' || kind === 'cancel') return Object.keys(value).length === 1 ? { kind } : undefined
  if (kind === 'answer' && Object.keys(value).length === 4) {
    const { request, action, value: reply } = value
    if (typeof request !== 'string' || !UUID.test(request) || typeof reply !== 'string' ||
        (action !== 'question' && action !== 'approval')) return undefined
    return { kind, action, request, value: reply }
  }
  if (kind === 'prompt') {
    if (Object.keys(value).length !== 3) return undefined
    const { text, messageId } = value
    if (typeof text !== 'string' || typeof messageId !== 'string') return undefined
    return { kind: 'prompt', text, messageId }
  }
  return undefined
}