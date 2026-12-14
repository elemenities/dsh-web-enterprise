import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sandbox } from '../m24/sandbox.mjs';
import { openBroker } from '../m24/broker.mjs';
import { mayUseTemporary, requireThat } from '../m25/contract.mjs';
import { Projection } from '../m25/projection.mjs';

const gone = value => requireThat(value, 410, 'ended');
const maxTTL = 20_000;

// One isolated worker per login, not an entry in Chat, Supervisor, FirstSend
// or the persistent catalog. The only long-lived record is a redacted audit.
export class Rooms {
  #active = new Map();
  #closing = new Set();
  #closed = false;
  constructor({ policy, identities, audit, operations }) {
    this.operations = operations;
    this.policy = policy;
    this.identities = identities;
    this.audit = audit;
  }
  get available() {
    return !this.#closed && this.policy?.enabled === true && this.policy.storage === 'tmpfs' &&
      Number.isSafeInteger(this.policy.ttlMs) && this.policy.ttlMs > 0 && this.policy.ttlMs <= maxTTL;
  }
  // Test harness observation, never an HTTP endpoint.
  live(id) { return this.#active.get(id); }
  get size() { return this.#active.size; }
  #owned(p) {
    return Array.from(this.#active.values()).find(room => room.login === p.csrf && room.owner === p.user && room.tenant === p.tenant);
  }
  #check(room) {
    gone(this.#active.get(room.id) === room);
    try {
      gone(Date.now() < room.expiresAt && performance.now() < room.deadline);
      const p = room.who();
      requireThat(mayUseTemporary(p) && p.user === room.owner && p.tenant === room.tenant && room.login === p.csrf);
      requireThat(this.policy.storage === 'tmpfs', 503, 'storage_unavailable');
    } catch (error) {
      this.#end(room, error.status === 410 ? 'expired' : 'revoked');
      throw error;
    }
  }
  get(p, id) {
    requireThat(mayUseTemporary(p));
    const room = this.#owned(p);
    gone(room && (!id || room.id === id));
    this.#check(room);
    requireThat(room.ready, 409, 'opening');
    return room;
  }
  describe(p) {
    const { id, expiresAt } = this.get(p);
    return { id, expiresAt };
  }
  async open(who) {
    const p = who();
    requireThat(mayUseTemporary(p));
    requireThat(this.available, 503, 'temporary_unavailable');
    const previous = this.#owned(p);
    if (previous) {
      await previous.opening;
      return this.describe(who());
    }
    const uid = this.identities.get(p.tenant);
    requireThat(uid, 503, 'temporary_unavailable');
    requireThat(this.#active.size + this.#closing.size < 4, 429, 'capacity');
    const ttl = this.policy.ttlMs;
    const room = { id: randomUUID(), owner: p.user, tenant: p.tenant, login: p.csrf, who,
      expiresAt: Date.now() + ttl, deadline: performance.now() + ttl, receipts: new Map(), ready: false };
    room.releaseWorker = this.operations?.reserve(p.tenant, 'worker');
    this.#active.set(room.id, room);
    room.watch = setInterval(() => { try { this.#check(room); } catch { /* revoked synchronously */ } }, 100);
    room.opening = this.#allocate(room, uid);
    try {
      await room.opening;
      return this.describe(who());
    } catch (error) {
      await this.#end(room, 'unavailable');
      throw error;
    }
  }
  async #allocate(room, uid) {
    const box = sandbox({ after: dispose => { room.dispose = dispose; } }, { uid, temporary: true });
    room.scratch = box.scratch;
    const worker = room.worker = await box.launch();
    this.#check(room);
    const isolation = worker.audit();
    requireThat(isolation.live && isolation.readOnly && isolation.autoRemove && isolation.network === 'none' &&
      isolation.log === 'none' && isolation.core === 0 && ['/state', '/tmp'].every(path => isolation.tmpfs.includes(path)) &&
      !isolation.mounts.some(m => m.writable) && isolation.isolation?.uid === uid && !isolation.isolation.docker,
      503, 'unsafe_worker');
    const broker = openBroker(worker, { conversation: room.id, tenant: room.tenant, user: room.owner,
      session: box.session, store: box.store });
    room.call = (method, params) => {
      this.#check(room);
      return broker.call(broker.grant, method, params);
    };
    // Creation emits the first policy records. Subscribe before they arrive:
    // ephemeral workers never retain a second frame buffer for replay.
    room.view = new Projection(box.session, randomUUID());
    room.unsubscribe = worker.subscribe(frame => {
      try {
        this.#check(room);
        room.view.push(frame);
        if (room.view.status === 'completed' && room.busy && !room.flushing) {
          room.flushing = true;
          room.call('flush').then(() => {
            room.releaseTurn?.();
            room.busy = false;
            room.flushing = false;
          }, () => this.#end(room, 'failed'));
        } else if (['aborted', 'failed'].includes(room.view.status)) this.#end(room, 'failed');
      } catch { this.#end(room, 'failed'); }
    });
    worker.closed.then(() => this.#end(room, 'lost'));
    const receipt = await room.call('create', { preset: 'chat' });
    requireThat(receipt.sessionId === box.session && receipt.preset === 'chat' && receipt.registered === false &&
      receipt.provider === 'm24' && receipt.model === 'local' && receipt.cwd === '/state/work', 503, 'unsafe_worker');
    this.#check(room);
    room.ready = true;
  }
  async send(who, id, { key, text }) {
    const room = this.get(who(), id);
    const digest = createHash('sha256').update(text).digest('hex');
    if (room.receipts.has(key)) {
      requireThat(room.receipts.get(key) === digest, 409, 'conflict');
      return;
    }
    requireThat(!room.busy, 409, 'busy');
    requireThat(room.receipts.size < 12, 429, 'turn_limit');
    room.releaseTurn = this.operations?.reserve(room.tenant, 'turn');
    room.receipts.set(key, digest);
    room.busy = true;
    room.view.begin(randomUUID());
    try {
      const messageId = randomUUID();
      const receipt = await room.call('prompt', { text, messageId });
      requireThat(receipt.messageId === messageId, 409, 'uncertain');
      this.get(who(), id);
    } catch (error) {
      await this.#end(room, 'failed');
      throw error;
    }
  }
  async events(who, id, last, res, publish) {
    const room = this.get(who(), id);
    if (last !== undefined) {
      const [target, cursor, ...rest] = last.split(':');
      requireThat(target === id && !rest.length && /^\d+$/.test(cursor) && Number(cursor) <= room.view.cursor, 409, 'stale_cursor');
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
    let version;
    while (!res.destroyed) {
      try { this.get(who(), id); }
      catch { res.end('data: {"status":"ended"}\n\n'); return; }
      const next = `${room.view.version}:${room.busy}`;
      if (version !== next) {
        version = next;
        const snap = room.view.snapshot();
        snap.status = room.busy ? 'running' : room.receipts.size ? 'completed' : 'ready';
        snap.expiresAt = room.expiresAt;
        if (!await publish(res, id, snap)) return;
      }
      await delay(50);
    }
  }
  stop(p, id) { return this.#end(this.get(p, id), 'stopped'); }
  logout(p) {
    const room = this.#owned(p);
    if (room) return this.#end(room, 'logout');
  }
  #end(room, outcome) {
    if (!this.#active.delete(room.id)) return room.ending;
    clearInterval(room.watch);
    room.unsubscribe?.();
    room.receipts.clear();
    room.view = room.call = room.who = room.login = null;
    const job = room.ending = this.#dispose(room, outcome);
    this.#closing.add(job);
    job.finally(() => this.#closing.delete(job));
    return job;
  }
  async #dispose(room, outcome) {
    await room.opening.catch(() => {});
    let status = outcome;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await room.dispose?.(); break; }
      catch {
        status = 'cleanup_retry';
        if (attempt === 2) { status = 'cleanup_failed'; this.#closed = true; break; }
        await delay(100);
      }
    }
    room.releaseTurn?.();
    room.releaseWorker?.();
    try { this.audit(randomUUID(), room, 'temporary.end', status); }
    catch { this.#closed = true; }
  }
  async close() {
    this.#closed = true;
    for (const room of this.#active.values()) this.#end(room, 'shutdown');
    await Promise.all(this.#closing);
  }
}
