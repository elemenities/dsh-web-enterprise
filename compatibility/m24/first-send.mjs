import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openBroker } from './broker.mjs';

const hash = text => createHash('sha256').update(JSON.stringify(['personal', 'persistent', 'chat', 'm24', 'local', text])).digest('hex');
const matching = (receipt, row) => receipt.sessionId === row.native && receipt.cwd === '/state/work' &&
  receipt.preset === 'chat' && !receipt.registered && receipt.provider === 'm24' && receipt.model === 'local';

// This contract covers the FIRST plain-text turn only. Anything ambiguous is
// non-replayable, including a persisted inbox entry without a completed turn.
async function evidence(call, row) {
  if (!(await call('stat')).exists) return 'blocked';
  const events = [];
  for (;;) {
    const { header, events: page } = await call('page', { offset: events.length, limit: 32 });
    if (header.id !== row.native || header.agentPreset !== 'chat' || header.cwd !== '/state/work' ||
        header.origin || header.isSeeded || header.parentSession) return 'blocked';
    events.push(...page);
    if (events.length > 256) return 'blocked';
    if (page.length < 32) break;
  }
  const all = type => events.filter(e => e.type === type);
  const one = type => {
    const matches = all(type);
    return matches.length === 1 ? matches[0] : undefined;
  };
  if (events.some((e, i) => e.seq !== i) || one('permission/preset')?.data.preset !== 'read-only' ||
      one('sandbox/mode')?.data.mode !== 'read-only' || one('approval/policy')?.data.policy !== 'ask') return 'blocked';
  // An ordinary resume of an unseeded session appends session/end-seed {}.
  // Never confuse this boundary with an inherited fork or admission.
  const boundaries = all('session/end-seed');
  if (boundaries.some(e => Object.keys(e.data).length)) return 'blocked';
  if (row.phase !== 'sending') return events.length === 3 + boundaries.length ? 'owned' : 'blocked';
  if (events.some(e => !['permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed', 'agent/inbox/spliced', 'turn/start',
    'step/start', 'system/message', 'user/message', 'request/header', 'request/context', 'session/title',
    'assistant/message', 'step/end', 'turn/end'].includes(e.type))) return 'blocked';
  const inserted = all('agent/inbox/spliced').flatMap(e => e.data.inserted);
  const prompts = all('user/message').filter(e => e.data.source.kind === 'user');
  const start = one('turn/start'), assistant = one('assistant/message'), end = one('turn/end');
  const request = one('request/header'), route = request?.data.header.config;
  const intended = message => message.id === row.message && message.source.kind === 'user' &&
    message.content.length === 1 && message.content[0].type === 'text' && hash(message.content[0].text) === row.payload;
  if (inserted.length !== 1 || !intended(inserted[0]) || prompts.length !== 1 || !intended(prompts[0].data) ||
      route?.provider !== 'm24' || route.model !== 'local' || start?.data.turn !== 1 || assistant?.data.turn !== 1 ||
      !assistant.data.message.content.some(b => b.type === 'text' && b.text) || end?.data.turn !== 1 ||
      end.data.reason.kind !== 'completed' || !(start.seq < prompts[0].seq && prompts[0].seq < request.seq &&
      request.seq < assistant.seq && assistant.seq < end.seq && end === events.at(-1))) return 'blocked';
  return 'completed';
}

// Private control plane only. The supervisor retains exclusive ownership of
// each sandbox across service restarts. A new boot on the SAME store proves
// the previous worker has exited; no clock-based live-writer takeover.
export class FirstSend {
  #db;
  constructor(path) {
    this.#db = new DatabaseSync(path, { timeout: 5000 });
    this.#db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS intent (
        tenant TEXT NOT NULL, user TEXT NOT NULL, token TEXT NOT NULL, payload TEXT NOT NULL,
        conversation TEXT NOT NULL UNIQUE, native TEXT NOT NULL UNIQUE, message TEXT NOT NULL UNIQUE,
        created INTEGER NOT NULL, store TEXT UNIQUE, boot TEXT, epoch INTEGER NOT NULL DEFAULT 0,
        phase TEXT NOT NULL DEFAULT 'reserved' CHECK (phase IN ('reserved','allocating','owned','sending','completed','blocked')),
        PRIMARY KEY (tenant,user,token)
      ) STRICT`);
  }
  close() { this.#db.close(); }

  // Only the controller sees this record. Drafts and unused reservations have
  // no worker, directory, native allocation, published ID or stored prompt.
  reserve({ tenant, user, token, text }, now = Date.now()) {
    if (![tenant, user, token].every(value => typeof value === 'string' && value.length && value.length <= 128) ||
        typeof text !== 'string' || !text || text.length > 4096) throw new Error('invalid intent');
    const payload = hash(text);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      let row = this.#db.prepare('SELECT * FROM intent WHERE tenant=? AND user=? AND token=?').get(tenant, user, token);
      if (!row) {
        row = this.#db.prepare(`INSERT INTO intent (tenant,user,token,payload,conversation,native,message,created)
          VALUES (?,?,?,?,?,?,?,?) RETURNING *`).get(tenant, user, token, payload, randomUUID(), randomUUID(), randomUUID(), now);
      }
      if (row.payload !== payload) throw new Error('payload conflict');
      this.#db.exec('COMMIT');
      return row;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  published({ tenant, user, token }) {
    return this.#db.prepare(`SELECT conversation FROM intent WHERE tenant=? AND user=? AND token=? AND phase='completed'`)
      .get(tenant, user, token)?.conversation;
  }

  expire(now = Date.now()) {
    return this.#db.prepare(`DELETE FROM intent WHERE rowid IN (SELECT rowid FROM intent
      WHERE phase='reserved' AND created <= ? ORDER BY created,rowid LIMIT 32)`).run(now - 300_000).changes;
  }

  writer(request, worker) {
    const { text } = request;
    const prior = this.reserve(request);
    const broker = openBroker(worker, { tenant: prior.tenant, user: prior.user, conversation: prior.conversation,
      session: prior.native, store: prior.store ?? worker.store });
    const call = (method, params) => broker.call(broker.grant, method, params);
    const row = this.#db.prepare(`UPDATE intent SET store=?,boot=?,epoch=epoch+1,
      phase=CASE WHEN phase='reserved' THEN 'allocating' ELSE phase END
      WHERE conversation=? AND epoch=? AND phase NOT IN ('completed','blocked') AND (boot IS NULL OR boot<>?) RETURNING *`)
      .get(worker.store, worker.name, prior.conversation, prior.epoch, worker.name);
    if (!row) throw new Error('already claimed or terminal');
    let mustRecover = prior.phase !== 'reserved';
    let issued = false;
    const move = (from, to) => {
      const result = this.#db.prepare(`UPDATE intent SET phase=? WHERE conversation=? AND epoch=? AND boot=? AND phase=?`)
        .run(to, row.conversation, row.epoch, worker.name, from);
      if (!result.changes) throw new Error('stale writer or phase');
      row.phase = to;
      return to;
    };
    const reconcile = async () => {
      const phase = row.phase;
      const next = await evidence(call, row);
      if (next === 'owned') {
        const receipt = await call('resume');
        if (!matching(receipt, row)) return move(phase, 'blocked');
      }
      const result = move(phase, next);
      mustRecover = false;
      return result;
    };
    return {
      async allocate() {
        if (prior.phase !== 'reserved' || issued) throw new Error('reconcile existing work');
        move('allocating', 'allocating');
        issued = true;
        return call('create', { preset: 'chat' });
      },
      own(receipt) {
        if (!issued) throw new Error('no allocation');
        return move('allocating', matching(receipt, row) ? 'owned' : 'blocked');
      },
      async dispatch() {
        if (mustRecover) throw new Error('reconcile existing work');
        move('owned', 'sending');
        const receipt = await call('prompt', { text, messageId: row.message });
        if (receipt.messageId !== row.message) return move('sending', 'blocked');
        return 'sending';
      },
      async finish() {
        if (mustRecover) throw new Error('reconcile existing work');
        move('sending', 'sending');
        await call('flush');
        return reconcile();
      },
      async recover() {
        if (!mustRecover) throw new Error('not recovering');
        return reconcile();
      },
    };
  }
}
