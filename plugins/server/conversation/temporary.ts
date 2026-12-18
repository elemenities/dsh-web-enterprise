import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { ApiError, type Snapshot } from '../../../packages/contracts/chat.js'
import type { TemporaryView } from '../../../packages/contracts/temporary.js'
import type { Broker } from '../../../packages/dsh-compat/broker.js'
import type { Caller } from './chat.js'

const TTL = 20_000
const MAX_ROOMS = 4 // live rooms plus jobs still settling
const MAX_TURNS = 12
const SWEEP = 100

const conflict = (code: 'conflict' | 'busy') => new ApiError(409, code)
const missing = () => new ApiError(404, 'not_found')
const denied = () => new ApiError(403, 'denied')
const unavailable = () => new ApiError(503, 'runtime_unavailable')

type Mode = 'open' | 'drain' | undefined
type Outcome = 'stopped' | 'expired' | 'revoked' | 'failed' | 'lost' | 'shutdown' | 'cleanup_failed'
const audited: Record<Outcome, number> = {
  stopped: 204, expired: 410, revoked: 403, failed: 503, lost: 503,
  shutdown: 200, cleanup_failed: 503,
}

type Room = {
  id: string; user: string; tenant: string; who: Caller
  expiresAt: number; deadline: number
  view: Snapshot; turns: Map<string, string>
  cancel: AbortController; gate: PromiseWithResolvers<void>
  prompt?: (text: string) => void
}

const blank = (): Snapshot => ({ cursor: 0, messages: [], draft: '', status: 'completed' })

// The opt-in marker is a private operator-owned regular file, read without
// following a final link. Exact "open" or "drain", one newline tolerated;
// anything else fails closed: admission off and active rooms revoked.
function marker(path: string): Mode {
  if (!isAbsolute(path)) return undefined
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 6 || stat.size < 4 ||
          (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()) return undefined
      const bytes = Buffer.allocUnsafe(7)
      if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) return undefined
      const value = bytes.toString('utf8', 0, stat.size)
      if (value === 'open' || value === 'open\n') return 'open'
      if (value === 'drain' || value === 'drain\n') return 'drain'
    } finally { closeSync(fd) }
  } catch { return undefined }
}

// No general input mode. Even a private "open" file cannot enable real
// prompts. The offline rehearsal parent preapproves a finite synthetic corpus
// over a launch-only socket, never in argv, the environment or a disk file.
function syntheticCorpus(): ReadonlySet<string> {
  const empty = new Set<string>()
  if (process.env.DSH_ENTERPRISE_SYNTHETIC_FD !== '3') return empty
  try {
    if (!fstatSync(3).isSocket()) return empty
    try {
      const packet = Buffer.allocUnsafe(4501)
      const size = readSync(3, packet, 0, packet.length, null)
      if (size < 5 || size > 4500 || packet.readUInt32BE() !== size - 4) return empty
      const values: unknown = JSON.parse(packet.toString('utf8', 4, size))
      if (!Array.isArray(values) || !values.length || values.length > 64 ||
          values.some(d => typeof d !== 'string' || !/^[a-f0-9]{64}$/.test(d))) return empty
      return new Set<string>(values)
    } finally { closeSync(3) }
  } catch { return empty }
}

// One isolated private native Chat worker per login, never an entry in Chat,
// the catalog or any persistent sink. The runtime adapter owns the worker;
// this module owns admission, the absolute lease, idempotent turns and
// content-free lifecycle outcomes. Drain refuses new opens and sends while
// existing reads, stops and expiry continue.
export class Temporary {
  readonly #rooms = new Map<AbortSignal, Room>()
  readonly #jobs = new Set<Promise<void>>()
  readonly #sweep: NodeJS.Timeout
  readonly #corpus = syntheticCorpus()
  #disabled = false

  constructor(private readonly broker: Broker, private readonly path: string) {
    this.#sweep = setInterval(() => {
      for (const room of this.#rooms.values()) {
        try { this.#check(room) } catch { this.#end(room, 'revoked') }
      }
    }, SWEEP)
    this.#sweep.unref()
  }

  get available(): boolean {
    return !this.#disabled && this.#corpus.size > 0 && marker(this.path) === 'open'
  }

  #principal(who: Caller) {
    const { grants, principal } = who.access()
    if (who.signal.aborted || !grants.has('chat.temporary.create') || !grants.has('model.local.use')) throw denied()
    return principal
  }

  // A starting worker has a valid lease but cannot accept input. Only its
  // own completion may revoke it, even if this login has since opened another.
  #check(room: Room) {
    if (this.#rooms.get(room.who.signal) !== room) throw missing()
    if (Date.now() >= room.expiresAt || performance.now() >= room.deadline) {
      this.#end(room, 'expired')
      throw missing()
    }
    const mode = marker(this.path)
    if (!mode) { this.#end(room, 'revoked'); throw unavailable() }
    const { user, tenant } = this.#principal(room.who)
    if (user !== room.user || tenant !== room.tenant) throw denied()
    return mode
  }

  #room(who: Caller, id: string): Room {
    const room = this.#rooms.get(who.signal)
    if (!room || room.id !== id) throw missing()
    this.#check(room)
    if (!room.prompt) throw conflict('busy')
    return room
  }

  #present(room: Room): TemporaryView {
    return { ...room.view, id: room.id, expiresAt: room.expiresAt }
  }

  read(who: Caller, id?: string): TemporaryView | undefined {
    this.#principal(who)
    const target = id ?? this.#rooms.get(who.signal)?.id
    if (target) return this.#present(this.#room(who, target))
    if (!marker(this.path)) throw unavailable()
    return undefined
  }

  async open(who: Caller): Promise<TemporaryView> {
    const { user, tenant } = this.#principal(who)
    if (!this.available) throw unavailable()
    const existing = this.#rooms.get(who.signal)
    if (existing) {
      await existing.gate.promise
      return this.#present(this.#room(who, existing.id))
    }
    if (this.#jobs.size >= MAX_ROOMS) throw new ApiError(429, 'busy')
    who.audit('temporary.reserve', 202, '')
    const room: Room = { id: randomUUID(), user, tenant, who,
      expiresAt: Date.now() + TTL, deadline: performance.now() + TTL,
      view: blank(), turns: new Map(), cancel: new AbortController(), gate: Promise.withResolvers<void>() }
    this.#rooms.set(who.signal, room)
    const job = this.broker.temporary({
      signal: AbortSignal.any([room.cancel.signal, who.signal]),
      check: () => this.#check(room),
      lost: () => this.#end(room, who.signal.aborted ? 'revoked' : 'lost'),
      opened: prompt => {
        if (this.#check(room) !== 'open') throw unavailable()
        who.audit('temporary.open', 200, '')
        room.prompt = prompt
        room.gate.resolve()
      },
      publish: view => {
        this.#check(room)
        if (view.status === 'failed' || view.status === 'aborted') this.#end(room, 'failed')
        else room.view = view
      },
    }).catch(() => {
      this.#disabled = true
      this.#end(room, 'lost')
      this.#outcome(who, 'cleanup_failed')
    })
    this.#jobs.add(job)
    void job.then(() => this.#jobs.delete(job))
    await room.gate.promise
    return this.#present(this.#room(who, room.id))
  }

  send(who: Caller, id: string, input: { key: string; text: string }): TemporaryView {
    const room = this.#room(who, id)
    if (!this.available) throw unavailable()
    const digest = createHash('sha256').update(input.text).digest('hex')
    if (!this.#corpus.has(digest)) throw denied()
    const seen = room.turns.get(input.key)
    if (seen) {
      if (seen !== digest) throw conflict('conflict')
      return this.#present(room)
    }
    if (room.view.status === 'running') throw conflict('busy')
    if (room.turns.size >= MAX_TURNS) throw new ApiError(429, 'busy')
    who.audit('temporary.send', 202, '')
    room.turns.set(input.key, digest)
    room.view = { ...room.view, status: 'running' }
    try { room.prompt!(input.text) }
    catch { this.#end(room, 'failed'); throw unavailable() }
    return this.#present(room)
  }

  stop(who: Caller, id: string): void {
    this.#end(this.#room(who, id), 'stopped')
  }

  #outcome(who: Caller, outcome: Outcome) {
    try { who.audit(`temporary.${outcome}`, audited[outcome], '') }
    catch { this.#disabled = true } // Audit loss must never impede disposal.
  }

  // One synchronous end: drop the room, clear its view and receipts, reject
  // the pending gate, abort the job and record the fixed outcome.
  #end(room: Room, outcome: Outcome): void {
    if (this.#rooms.get(room.who.signal) !== room) return
    this.#rooms.delete(room.who.signal)
    room.view = blank()
    room.turns.clear()
    delete room.prompt
    room.gate.reject(unavailable())
    room.cancel.abort()
    this.#outcome(room.who, outcome)
  }

  async close(): Promise<void> {
    this.#disabled = true
    clearInterval(this.#sweep)
    for (const room of this.#rooms.values()) this.#end(room, 'shutdown')
    await Promise.allSettled(this.#jobs)
  }
}
