import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ApiError, type Snapshot, type Submission } from '../../../packages/contracts/chat.js'
import type { Access, Availability, Permission } from '../../../packages/contracts/identity.js'
import { Broker } from '../../../packages/dsh-compat/broker.js'
import { permits } from '../rbac/policy.js'
import { Work } from './work.js'
import { Temporary } from './temporary.js'
import { initializeHistory, listHistory, changeHistory, type HistoryChange, type HistoryFilter } from './history.js'

const actions = new Set<Permission>(['chat.personal.create', 'chat.personal.read', 'chat.personal.send',
  'chat.personal.update', 'chat.personal.delete', 'chat.search'])
export const available: Availability = { native: actions, environment: actions, temporary: false }
export type Caller = { access(): Access; signal: AbortSignal; audit(action: string, status: number, id: string): void }
type Row = { id: string; tenant: string; owner: string; session: string; attempt: string; status: Snapshot['status']; cursor: number; archived: number; title: string }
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

// Hold a separate SQLite lock for the controller lifetime. It survives no
// process death and does not exclude read-only inspectors of the catalog.
export class Chat {
  readonly #db: DatabaseSync
  readonly #lease: DatabaseSync
  readonly #active = new Map<string, Run>()
  readonly #reading = new Map<string, Promise<Snapshot>>()
  readonly #writes = new Set<Promise<void>>()
  readonly #lifetime = new AbortController()
  readonly work?: Work
  readonly temporary?: Temporary
  constructor(private readonly broker: Broker, roster?: (tenant: string) => readonly string[]) {
    const path = join(broker.root, 'catalog.sqlite')
    const lock = join(broker.root, 'controller.sqlite')
    const fresh = readdirSync(broker.root).length === 0
    if (!fresh && (!existsSync(path) || !lstatSync(path).isFile() || !lstatSync(path).size)) throw unavailable()
    if (existsSync(lock) && !lstatSync(lock).isFile()) throw unavailable()
    this.#lease = new DatabaseSync(lock)
    let catalog: DatabaseSync | undefined
    try {
      this.#lease.exec('BEGIN EXCLUSIVE')
      const db = this.#db = catalog = new DatabaseSync(path)
      if (!fresh) {
        db.prepare('SELECT id,owner,tenant,attempt,published FROM conversations LIMIT 0').all()
        db.prepare('SELECT id,key,attempt,digest FROM receipts LIMIT 0').all()
      }
      db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, session TEXT UNIQUE NOT NULL,
        attempt TEXT NOT NULL, status TEXT NOT NULL, cursor INTEGER NOT NULL, published INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS personal ON conversations(tenant,owner,id);
      CREATE TABLE IF NOT EXISTS receipts (
        tenant TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL,
        id TEXT NOT NULL REFERENCES conversations(id), attempt TEXT NOT NULL, PRIMARY KEY(tenant,owner,key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS recovery (
        id TEXT PRIMARY KEY REFERENCES conversations(id), attempt TEXT NOT NULL, message TEXT NOT NULL
      ) STRICT;`)
      initializeHistory(db)
      db.exec('CREATE TABLE IF NOT EXISTS controller (slot INTEGER PRIMARY KEY CHECK(slot=1), launch TEXT NOT NULL) STRICT')
      const previous = db.prepare('SELECT launch FROM controller WHERE slot=1').get()
      const launch = broker.drain(previous?.launch as string | undefined)
      db.prepare('INSERT OR REPLACE INTO controller VALUES (1,?)').run(launch)
      if (roster) this.work = new Work(db, broker, roster, available, this.#lifetime.signal)
      // Claims and ownership committed together before spawning. A worker
      // cannot receive a prompt until publication. Preserve receipts even
      // for interrupted opens, so retries cannot create another session.
      db.exec(`UPDATE conversations SET status='failed' WHERE status='running'`)
      this.#reap()
      const marker = process.env.DSH_ENTERPRISE_TEMPORARY
      if (marker !== undefined) this.temporary = new Temporary(broker, marker)
    } catch (error) {
      catalog?.close()
      this.#lease.close()
      throw error
    }
  }

  #reap() {
    const rows = this.#db.prepare(`SELECT c.id,c.tenant,c.owner,c.session,c.attempt FROM conversations c
      JOIN recovery r ON r.id=c.id AND r.attempt=c.attempt
      WHERE c.published=0 AND c.status='failed' LIMIT 4`).all()
    for (const row of rows) {
      this.broker.discard(row as Pick<Row, 'tenant' | 'owner' | 'session' | 'attempt'>)
      this.#db.prepare('DELETE FROM recovery WHERE id=?').run(row.id!)
    }
  }

  async close() {
    this.#lifetime.abort()
    // Keep the catalog open until the workers have released their mounts
    // and each interrupted attempt has recorded its terminal outcome.
    await Promise.allSettled([...this.#writes, ...this.#reading.values(), this.work?.close(), this.temporary?.close()])
    this.#db.close()
    this.#lease.close()
  }

  #row(who: Caller, id: string) {
    const { tenant, owner } = authorize(who, 'chat.personal.read')
    const row = this.#db.prepare(`SELECT ${columns},archived,title FROM conversations JOIN history USING(id)
      WHERE id=? AND tenant=? AND owner=? AND published=1 AND deleted=0`)
      .get(id, tenant, owner) as Row | undefined
    if (!row) throw new ApiError(404, 'not_found')
    return row
  }

  list(who: Caller, filter: HistoryFilter) {
    const { tenant, owner } = authorize(who, 'chat.personal.read')
    if (filter.q) authorize(who, 'chat.search')
    return listHistory(this.#db, tenant, owner, filter)
  }

  metadata(who: Caller, id: string) {
    const { title, archived } = this.#row(who, id)
    return { title, archived: !!archived }
  }

  change(who: Caller, id: string, change: HistoryChange) {
    const row = this.#row(who, id)
    authorize(who, 'confirm' in change ? 'chat.personal.delete' : 'chat.personal.update', row)
    if (this.#active.has(id) || this.#reading.has(id) || row.status === 'running') throw conflict()
    if ('confirm' in change && change.confirm !== id) throw new ApiError(400, 'invalid_request')
    who.audit('chat.change', 202, id)
    changeHistory(this.#db, id, change)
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
    if (previous && (previous.archived || !['completed', 'aborted'].includes(previous.status))) throw conflict()
    const id = target ?? randomUUID()
    const session = previous?.session ?? randomUUID()
    const attempt = randomUUID()
    const messageId = randomUUID()
    this.#capacity(id)
    if (!previous) this.#reap()
    check()
    who.audit('chat.reserve', 202, id)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (previous) {
        const update = db.prepare(`UPDATE conversations SET attempt=?,status='running' WHERE id=? AND attempt=? AND status=?`)
        if (!update.run(attempt, id, previous.attempt, previous.status).changes) throw conflict()
      } else db.prepare(`INSERT INTO conversations VALUES (?,?,?,?,?,'running',0,0)`).run(id, tenant, owner, session, attempt)
      db.prepare('INSERT INTO receipts VALUES (?,?,?,?,?,?)').run(tenant, owner, input.key, digest, id, attempt)
      db.prepare('INSERT INTO recovery VALUES (?,?,?)').run(id, attempt, messageId)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }

    const gate = Promise.withResolvers<void>()
    const run: Run = { attempt, accepted: gate.promise, cancel: new AbortController(),
      view: { messages: [], cursor: 0, draft: '', status: 'running' } }
    this.#active.set(id, run)
    const finish = (view: Snapshot, lost = false) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE conversations SET status=?,cursor=? WHERE id=? AND attempt=?').run(view.status, view.cursor, id, attempt)
        if (!lost) db.prepare('DELETE FROM recovery WHERE id=? AND attempt=?').run(id, attempt)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
      run.view = view
      who.audit('chat.' + view.status, view.status === 'failed' ? 503 : 200, id)
    }
    const write = this.broker.execute({ session, tenant, owner, attempt, operation: previous ? 'resume' : 'create', check,
      signal: AbortSignal.any([who.signal, this.#lifetime.signal]), cancel: run.cancel.signal,
      prompt: { text: input.text, messageId },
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
      finish({ ...run.view, draft: '', status: 'failed' }, true)
      if (!previous) this.#reap()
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
    const recovery = this.#db.prepare('SELECT message FROM recovery WHERE id=? AND attempt=?').get(id, row.attempt)
    const read = this.broker.execute({ ...row, operation: 'history', check,
      ...(recovery ? { verifyMessage: recovery.message as string } : {}),
      signal: AbortSignal.any([who.signal, this.#lifetime.signal]), publish() { throw unavailable() } })
    this.#reading.set(id, read)
    try {
      const view = await read
      check()
      if (view.cursor < row.cursor) throw unavailable()
      if (recovery && view.status === 'completed') {
        // Only a cold replay proving this exact prompt and its completed
        // terminal can settle a lost acknowledgement as successful.
        who.audit('chat.recovered', 200, id)
        this.#db.exec('BEGIN IMMEDIATE')
        try {
          this.#db.prepare(`UPDATE conversations SET status='completed',cursor=? WHERE id=? AND attempt=?`)
            .run(view.cursor, id, row.attempt)
          this.#db.prepare('DELETE FROM recovery WHERE id=?').run(id)
          this.#db.exec('COMMIT')
        } catch (error) { this.#db.exec('ROLLBACK'); throw error }
      } else if (row.status === 'failed') view.status = 'failed'
      else if (view.status !== row.status) throw unavailable()
      return { view, attempt: row.attempt }
    } catch { check(); throw unavailable() }
    finally { this.#reading.delete(id) }
  }
}
