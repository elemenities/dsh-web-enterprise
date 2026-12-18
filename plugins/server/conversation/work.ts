import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import { ApiError, type Snapshot } from '../../../packages/contracts/chat.js'
import type { Availability, Permission } from '../../../packages/contracts/identity.js'
import type { answer, pending, saveArtifact, workSend } from '../../../packages/contracts/projects.js'
import type { Broker } from '../../../packages/dsh-compat/broker.js'
import type { Caller } from './chat.js'
import { Projects } from './projects.js'

type Input = z.infer<typeof workSend>
type Row = { id: string; tenant: string; owner: string; project: string | null; mode: Input['mode'];
  session: string; attempt: string; status: Snapshot['status']; cursor: number }
type Request = z.infer<typeof pending>
type Run = {
  accepted: Promise<void>; view: Snapshot; attempt: string; cancel: AbortController; check(): void
  pending: { event: Request; expires: number; reply(value: string): void } | null
}
const denied = () => new ApiError(403, 'denied')
const conflict = () => new ApiError(409, 'conflict')
const missing = () => new ApiError(404, 'not_found')
const unavailable = () => new ApiError(503, 'runtime_unavailable')
const permission = (mode: Input['mode']) => mode === 'chat' ? 'project.chat.run' : 'project.agent.run'

// Separate tables prevent a disabled extension (including a Chat-only rollback)
// from interpreting a shared session or a Standard turn as personal Chat.
export class Work {
  readonly projects: Projects
  readonly available: Availability
  readonly #runs = new Map<string, Run>()
  readonly #jobs = new Set<Promise<unknown>>()
  readonly #reading = new Set<string>()

  constructor(private db: DatabaseSync, private broker: Broker, roster: (tenant: string) => readonly string[],
    chat: Availability, private lifetime: AbortSignal) {
    const actions = new Set<Permission>([...chat.native, 'agent.personal.run', 'project.read', 'project.list',
      'project.create', 'project.manage', 'project.chat.run', 'project.agent.run', 'file.read', 'file.write'])
    this.available = { native: actions, environment: actions, temporary: false }
    this.projects = new Projects(db, roster, async (operation, row, check) => {
      let result: string | undefined
      await this.#track(broker.execute({ operation, project: row.id, tenant: row.tenant, owner: row.owner,
        session: randomUUID(), attempt: randomUUID(), workspace: row.workspace || 'new', title: row.name,
        check: () => { lifetime.throwIfAborted(); check() }, signal: lifetime,
        managed(workspace) { result = workspace }, publish() { throw unavailable() } }))
      if (!result) throw unavailable()
      return result
    })
    db.exec(`CREATE TABLE IF NOT EXISTS work (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, project TEXT REFERENCES projects(id),
      mode TEXT NOT NULL CHECK(mode IN ('chat','standard')), session TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL,
      status TEXT NOT NULL, cursor INTEGER NOT NULL, published INTEGER NOT NULL,
      CHECK(project IS NOT NULL OR mode='standard')
    ) STRICT;
    CREATE TABLE IF NOT EXISTS work_receipts (
      tenant TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL,
      id TEXT NOT NULL REFERENCES work(id), attempt TEXT NOT NULL, PRIMARY KEY(tenant,owner,key)
    ) STRICT;
    UPDATE work SET status='failed' WHERE status='running';`)
  }

  #track<T>(job: Promise<T>) {
    this.#jobs.add(job)
    const done = () => this.#jobs.delete(job)
    void job.then(done, done)
    return job
  }

  async close() { await Promise.allSettled(this.#jobs) }

  #authorize(who: Caller, row: Row, write = false) {
    this.lifetime.throwIfAborted()
    const { principal, grants } = who.access()
    if (principal.tenant !== row.tenant || (!row.project && principal.user !== row.owner)) throw missing()
    if (row.project) {
      const project = this.projects.require(who, row.project, permission(row.mode), write)
      if (write && principal.user !== row.owner) throw denied()
      return project
    }
    if (!grants.has('agent.personal.run') || row.mode !== 'standard') throw denied()
  }

  #row(who: Caller, id: string, write = false) {
    const row = this.db.prepare('SELECT * FROM work WHERE id=? AND tenant=? AND published=1')
      .get(id, who.access().principal.tenant) as Row | undefined
    if (!row) throw missing()
    this.#authorize(who, row, write)
    return row
  }

  list(who: Caller, project?: string) {
    const { principal: { tenant, user }, grants } = who.access()
    if (project) this.projects.require(who, project)
    else if (!grants.has('agent.personal.run')) throw denied()
    const rows = this.db.prepare(`SELECT id,mode,owner,status FROM work WHERE tenant=? AND project IS ? AND published=1
      AND (project IS NOT NULL OR owner=?) ORDER BY rowid DESC`).all(tenant, project ?? null, user) as Row[]
    return rows.filter(row => !project || grants.has(permission(row.mode)))
      .map(({ id, mode, status, owner }) => ({ id, mode, status, writer: owner === user }))
  }

  #capacity(id: string) {
    if (this.#reading.has(id) || this.#runs.has(id)) throw conflict()
    if (this.#jobs.size >= 4) throw new ApiError(429, 'busy')
  }

  async send(who: Caller, target: string | undefined, input: Input) {
    const { tenant, user: owner } = who.access().principal
    const previous = target ? this.#row(who, target, true) : undefined
    const project = input.project ?? null
    if (previous && (project !== previous.project || previous.mode !== input.mode)) throw conflict()
    const id = target ?? randomUUID()
    const row: Row = { id, tenant, owner, project, mode: input.mode, session: previous?.session ?? randomUUID(),
      attempt: randomUUID(), status: 'running', cursor: previous?.cursor ?? 0 }
    const scope = this.#authorize(who, row, true)
    const check = () => {
      const current = this.#authorize(who, row, true)
      if (current?.version !== scope?.version) throw conflict()
    }
    const digest = createHash('sha256').update(JSON.stringify([target, input])).digest('hex')
    const receipt = this.db.prepare('SELECT id,attempt,digest FROM work_receipts WHERE tenant=? AND owner=? AND key=?')
      .get(tenant, owner, input.key) as { id: string; attempt: string; digest: string } | undefined
    if (receipt) {
      if (receipt.digest !== digest) throw conflict()
      const active = this.#runs.get(receipt.id)
      if (active?.attempt === receipt.attempt) await active.accepted
      this.#row(who, receipt.id, true)
      return { id: receipt.id, attempt: receipt.attempt }
    }
    if (previous && previous.status !== 'completed' && previous.status !== 'aborted') throw conflict()
    this.#capacity(id)
    const release = project ? this.projects.lease(project) : undefined
    const { attempt, session, mode } = row
    const db = this.db
    try {
      who.audit('work.reserve', 202, id)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (previous) db.prepare("UPDATE work SET status='running',attempt=? WHERE id=?").run(attempt, id)
        else db.prepare("INSERT INTO work VALUES (?,?,?,?,?,?,?,'running',0,0)").run(id, tenant, owner, project, mode, session, attempt)
        db.prepare('INSERT INTO work_receipts VALUES (?,?,?,?,?,?)').run(tenant, owner, input.key, digest, id, attempt)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
    } catch (error) { release?.(); throw error }

    const gate = Promise.withResolvers<void>()
    const run: Run = { attempt, accepted: gate.promise, check, cancel: new AbortController(), pending: null,
      view: { cursor: 0, draft: '', messages: [], status: 'running' } }
    this.#runs.set(id, run)
    // A silent native question must not require a browser poll to observe
    // revocation. Removing a member also advances the project generation.
    const timer = setInterval(() => {
      try {
        check()
        if (!run.pending || Date.now() < run.pending.expires) return
      } catch { /* fail closed */ }
      run.pending = null
      run.cancel.abort()
    }, 150)
    const job = this.broker.execute({ tenant, owner, session, attempt, mode, check,
      ...(scope ? { project: scope.id, workspace: scope.workspace } : {}),
      operation: previous ? 'resume' : 'create', prompt: { text: input.text, messageId: randomUUID() },
      signal: AbortSignal.any([who.signal, this.lifetime]), cancel: run.cancel.signal,
      opened(view) {
        if (previous && (view.status !== previous.status || view.cursor < previous.cursor)) throw conflict()
        who.audit('work.dispatch', 202, id)
        db.prepare('UPDATE work SET published=1 WHERE id=? AND attempt=?').run(id, attempt)
        run.view = { ...view, status: 'running' }
        gate.resolve()
      },
      ask(action, request, reply) {
        if (run.pending || run.cancel.signal.aborted) throw conflict()
        run.pending = { event: { action, request }, reply, expires: Date.now() + 10_000 }
      },
      publish(view) { run.view = view },
    }).then(view => {
      check()
      db.prepare('UPDATE work SET status=?,cursor=? WHERE id=? AND attempt=?').run(view.status, view.cursor, id, attempt)
      who.audit('work.' + view.status, 200, id)
    }).catch(() => {
      gate.reject(unavailable())
      db.prepare("UPDATE work SET status='failed' WHERE id=? AND attempt=?").run(id, attempt)
    }).finally(() => {
      clearInterval(timer)
      this.#runs.delete(id)
      release?.()
    })
    this.#track(job)
    await gate.promise
    check()
    return { id, attempt }
  }

  respond(who: Caller, id: string, input: z.infer<typeof answer> | { attempt: string }) {
    this.#row(who, id, true)
    const run = this.#runs.get(id)
    if (!run || input.attempt !== run.attempt || run.cancel.signal.aborted) throw conflict()
    run.check()
    if (!('action' in input)) {
      who.audit('work.cancel', 202, id)
      run.pending = null
      run.cancel.abort()
      return
    }
    const pending = run.pending
    if (!pending || pending.event.request !== input.request || pending.event.action !== input.action ||
        Date.now() >= pending.expires) throw conflict()
    who.audit('work.' + input.action, 202, id)
    run.pending = null
    pending.reply(input.value)
  }

  async read(who: Caller, id: string) {
    const row = this.#row(who, id)
    const { tenant, owner, project, session, attempt, mode } = row
    const writer = owner === who.access().principal.user
    const common = { id, project, attempt, mode, writer }
    const run = this.#runs.get(id)
    if (run) {
      await run.accepted
      this.#authorize(who, row)
      const pending = writer && run.pending && Date.now() < run.pending.expires ? run.pending.event : null
      return { ...common, ...run.view, pending }
    }
    if (row.status === 'running') throw conflict()
    this.#capacity(id)
    const scope = this.#authorize(who, row)
    // Even cold readers boot the registry and share the project mount.
    const release = project ? this.projects.lease(project) : undefined
    this.#reading.add(id)
    try {
      const check = () => { this.#authorize(who, row) }
      const view = await this.#track(this.broker.execute({ tenant, owner, session, attempt, mode, operation: 'history', check,
        ...(scope ? { project: scope.id, workspace: scope.workspace || 'retired' } : {}),
        signal: AbortSignal.any([who.signal, this.lifetime]), publish() { throw unavailable() } }))
      check()
      if (view.cursor < row.cursor || (row.status !== 'failed' && row.status !== view.status)) throw unavailable()
      return { ...common, ...view, status: row.status, pending: null }
    } finally { release?.(); this.#reading.delete(id) }
  }

  async artifact(who: Caller, project: string, input: z.infer<typeof saveArtifact>) {
    this.projects.require(who, project, 'file.write', true)
    const row = this.#row(who, input.conversation, true)
    if (row.project !== project || row.mode !== 'standard' || row.status !== 'completed' || row.attempt !== input.attempt) throw conflict()
    const view = await this.read(who, row.id)
    const message = view.messages.at(-1)
    if (!message || message.role !== 'assistant') throw conflict()
    this.projects.put(who, project, input.version, input.name, message.text, true)
  }
}
