import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ApiError, type Snapshot, type Submission } from '../../../packages/contracts/chat.js'
import type { Access, Availability, Permission } from '../../../packages/contracts/identity.js'
import { Broker } from '../../../packages/dsh-compat/broker.js'
import { permits } from '../rbac/policy.js'

const actions = new Set<Permission>(['chat.personal.create', 'chat.personal.read', 'chat.personal.send'])
export const available: Availability = { native: actions, environment: actions, temporary: false }
export type Caller = { access(): Access; signal: AbortSignal; audit(action: string, status: number, id: string): void }
type Row = { id: string; tenant: string; owner: string; session: string; attempt: string; status: Snapshot['status']; cursor: number }
type Run = { view: Snapshot; attempt: string; cancel: AbortController; accepted: Promise<void> }
const columns = 'id, tenant, owner, session, attempt, status, cursor'
const conflict = () => new ApiError(409, 'conflict')
const unavailable = () => new ApiError(503, 'runtime_unavailable')

function authorize(who: Caller, action: Permission, row?: Row) {
  const access = who.access()
  const { tenant, user: owner } = access.principal
  if (!permits(access, action, { tenant: row?.tenant ?? tenant, owner: row?.owner ?? owner,
    scope: 'personal', retention: 'persistent' }, available)) throw new ApiError(403, 'denied')
  return { tenant, owner }
}

// Single controller, private per-install catalog. No text or credentials.
// A reservation survives failure; never resubmit an uncertain native write.
export class Chat {
  readonly #db: DatabaseSync
  readonly #active = new Map<string, Run>()
  readonly #reading = new Map<string, Promise<Snapshot>>()
  readonly #writes = new Set<Promise<void>>()
  readonly #lifetime = new AbortController()
  constructor(private readonly broker: Broker) {
    const db = this.#db = new DatabaseSync(join(broker.root, 'catalog.sqlite'))
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, session TEXT UNIQUE NOT NULL,
        attempt TEXT NOT NULL, status TEXT NOT NULL, cursor INTEGER NOT NULL, published INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS personal ON conversations(tenant,owner,id);
      CREATE TABLE IF NOT EXISTS receipts (
        tenant TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL,
        id TEXT NOT NULL REFERENCES conversations(id), attempt TEXT NOT NULL, PRIMARY KEY(tenant,owner,key)
      ) STRICT;`)
  }

  async close() {
    this.#lifetime.abort()
    // Keep the catalog open until the workers have released their mounts
    // and each interrupted attempt has recorded its terminal outcome.
    await Promise.allSettled([...this.#writes, ...this.#reading.values()])
    this.#db.close()
  }

  #row(who: Caller, id: string) {
    const { tenant, owner } = authorize(who, 'chat.personal.read')
    const row = this.#db.prepare(`SELECT ${columns} FROM conversations WHERE id=? AND tenant=? AND owner=? AND published=1`)
      .get(id, tenant, owner) as Row | undefined
    if (!row) throw new ApiError(404, 'not_found')
    return row
  }

  list(who: Caller, after: string) {
    const { tenant, owner } = authorize(who, 'chat.personal.read')
    if (after) this.#row(who, after)
    const rows = this.#db.prepare(`SELECT id,status FROM conversations WHERE tenant=? AND owner=? AND published=1 AND id>? ORDER BY id LIMIT 21`)
      .all(tenant, owner, after)
    const next = rows.length > 20 ? rows[19]!.id : null
    if (next) rows.pop()
    return { items: rows, next }
  }

  #capacity(id: string) {
    if (this.#active.has(id) || this.#reading.has(id)) throw conflict()
    if (this.#active.size + this.#reading.size >= 4) throw new ApiError(429, 'busy')
  }

  async send(who: Caller, target: string | undefined, input: Submission) {
    const previous = target ? this.#row(who, target) : undefined
    const check = () => {
      if (this.#lifetime.signal.aborted) throw unavailable()
      if (!target) authorize(who, 'chat.personal.create')
      authorize(who, 'chat.personal.read', previous)
      return authorize(who, 'chat.personal.send', previous)
    }
    const { tenant, owner } = check()
    const digest = createHash('sha256').update(JSON.stringify([target, input.text, input.mode, input.model])).digest('hex')
    const db = this.#db
    const receipt = db.prepare('SELECT id,attempt,digest FROM receipts WHERE tenant=? AND owner=? AND key=?')
      .get(tenant, owner, input.key) as { id: string; attempt: string; digest: string } | undefined
    if (receipt) {
      if (receipt.digest !== digest) throw conflict()
      const active = this.#active.get(receipt.id)
      if (active?.attempt === receipt.attempt) await active.accepted
      check()
      const row = this.#row(who, receipt.id)
      if (row.status === 'running' && !active) throw conflict()
      return { id: receipt.id, attempt: receipt.attempt }
    }
    if (previous && !['completed', 'aborted'].includes(previous.status)) throw conflict()
    const id = target ?? randomUUID()
    const session = previous?.session ?? randomUUID()
    const attempt = randomUUID()
    this.#capacity(id)
    who.audit('chat.reserve', 202, id)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (previous) {
        const update = db.prepare(`UPDATE conversations SET attempt=?,status='running' WHERE id=? AND attempt=? AND status=?`)
        if (!update.run(attempt, id, previous.attempt, previous.status).changes) throw conflict()
      } else db.prepare(`INSERT INTO conversations VALUES (?,?,?,?,?,'running',0,0)`).run(id, tenant, owner, session, attempt)
      db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?,?)').run(tenant, owner, input.key, digest, id, attempt)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }

    const gate = Promise.withResolvers<void>()
    const run: Run = { attempt, accepted: gate.promise, cancel: new AbortController(),
      view: { messages: [], cursor: 0, draft: '', status: 'running' } }
    this.#active.set(id, run)
    const finish = (view: Snapshot) => {
      db.prepare('UPDATE conversations SET status=?,cursor=? WHERE id=? AND attempt=?').run(view.status, view.cursor, id, attempt)
      run.view = view
      who.audit('chat.' + view.status, view.status === 'failed' ? 503 : 200, id)
    }
    const write = this.broker.execute({ session, tenant, owner, operation: previous ? 'resume' : 'create', check,
      signal: AbortSignal.any([who.signal, this.#lifetime.signal]), cancel: run.cancel.signal,
      prompt: { text: input.text, messageId: randomUUID() },
      opened(view) {
        if (previous && (view.status !== previous.status || view.cursor < previous.cursor)) throw conflict()
        who.audit('chat.dispatch', 202, id)
        db.prepare('UPDATE conversations SET published=1 WHERE id=? AND attempt=?').run(id, attempt)
        run.view = { ...view, status: 'running', draft: '' }
        gate.resolve()
      },
      publish(view) { run.view = view },
    }).then(finish, () => {
      gate.reject(unavailable())
      finish({ ...run.view, draft: '', status: 'failed' })
    }).catch(() => {
      // A storage/audit outage must not publish a successful terminal.
      run.view = { ...run.view, draft: '', status: 'failed' }
      gate.reject(unavailable())
    }).finally(() => {
      this.#active.delete(id)
      this.#writes.delete(write)
    })
    this.#writes.add(write)
    await run.accepted
    check()
    return { id, attempt }
  }

  cancel(who: Caller, id: string, attempt: string) {
    const row = this.#row(who, id)
    authorize(who, 'chat.personal.send', row)
    const run = this.#active.get(id)
    if (!run || run.attempt !== attempt || run.cancel.signal.aborted || run.view.status !== 'running') throw conflict()
    who.audit('chat.cancel', 202, id)
    run.cancel.abort()
  }

  async read(who: Caller, id: string) {
    const row = this.#row(who, id)
    const check = () => {
      if (this.#lifetime.signal.aborted) throw unavailable()
      authorize(who, 'chat.personal.read', row)
    }
    const run = this.#active.get(id)
    if (run) {
      await run.accepted
      check()
      return run
    }
    if (row.status === 'running') throw conflict()
    this.#capacity(id)
    const read = this.broker.execute({ ...row, operation: 'history', check,
      signal: AbortSignal.any([who.signal, this.#lifetime.signal]), publish() { throw unavailable() } })
    this.#reading.set(id, read)
    try {
      const view = await read
      if (row.status === 'failed') view.status = 'failed'
      if (view.status !== row.status || view.cursor < row.cursor) throw unavailable()
      return { view, attempt: row.attempt }
    } catch { check(); throw unavailable() }
    finally { this.#reading.delete(id) }
  }
}
