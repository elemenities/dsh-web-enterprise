// M25.C pure projection. Normalizes verified M24 worker frames (session.event
// and delta) into a detached, display-safe snapshot. No HTTP, no SSE, no
// native IDs, no raw envelope exposure; every emitted field is presentation
// data only. Durable cursor and transient draft/revision stay separate.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Bounded tolerance for out-of-order delivery; beyond this the feed is
// untrustworthy and the frame is rejected instead of buffered forever.
const WINDOW = 64;
// Harmless configuration/runtime echoes: advance the cursor, expose nothing.
const IGNORABLE = new Set([
  'permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed',
  'agent/inbox/spliced', 'step/start', 'step/end', 'request/header',
  'request/context', 'session/title', 'system/message',
]);
// Anything unknown that smells like an interactive or approval/policy request
// must never be guessed at; the feed owner decides. The exact ignorable
// echoes above stay harmless regardless of their names.
const SUSPECT = /request|approval|permission|policy|interactive|confirm|prompt|question|tool|challenge/i;

const text = blocks => Array.isArray(blocks)
  ? blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('')
  : '';

export class Projection {
  #session; #attempt; #mode;
  pending = null;
  #tool = null;
  #lost = false;
  #status = 'running';
  #cursor = 0;          // next durable seq
  #revision = 0;        // last applied 1-based frame revision
  #turn = null;         // open turn number, correlated from turn/start
  #open = false;        // a turn is currently awaiting its terminal
  #answered = false;    // assistant/message seen for the open turn
  #draft = '';          // live assistant text only, never durable
  #messages = [];       // { id: String(seq), role, text }
  #pending = new Map(); // seq -> event awaiting a contiguous drain

  constructor(sessionId, attemptUUID, mode = 'chat') {
    this.#mode = mode;
    if (!UUID.test(sessionId ?? '') || !UUID.test(attemptUUID ?? '')) throw new Error('invalid projection identity');
    this.#session = sessionId;
    this.#attempt = attemptUUID;
  }

  // A new attempt after seeding older history: the transcript and cursor are
  // durable and stay; only the live attempt state restarts.
  begin(attemptUUID) {
    if (!UUID.test(attemptUUID ?? '')) throw new Error('invalid attempt');
    this.#attempt = attemptUUID;
    this.#tool = null;
    this.#status = 'running';
    this.#turn = null;
    this.#open = false;
    this.#answered = false;
    this.#revision = 0;
    this.#draft = '';
  }

  // Worker loss outside any terminal event.
  fail() {
    this.#lost = true;
    this.#status = 'failed';
    this.#open = false;
    this.#draft = '';
  }

  // Returns true when the frame changed state, false when deduplicated.
  // Throws on foreign session, malformed frames or suspect unknown requests.
  push(frame) {
    const params = frame?.params;
    if (frame?.method !== 'delta' && frame?.method !== 'session.event') throw new Error('unknown frame');
    if (params?.sessionId !== this.#session) throw new Error('foreign session');
    if (this.#lost) return false;
    if (frame.method === 'delta') {
      if (!this.#open || this.#answered || this.#status !== 'running') return false;
      const revision = params.revision ?? this.#revision + 1;
      if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('invalid revision');
      if (revision <= this.#revision) return false;
      if (revision !== this.#revision + 1 || typeof params.text !== 'string') throw new Error('invalid delta');
      this.#revision = revision;
      this.#draft += params.text;
      return true;
    }
    const event = params.event;
    if (!event || typeof event.type !== 'string' || !Number.isSafeInteger(event.seq) || event.seq < 0 ||
        !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) {
      throw new Error('invalid event');
    }
    if (event.seq < this.#cursor) return false; // replay of applied history
    const kind = this.#classify(event);
    if (kind === 'suspect') throw new Error('interactive request refused');
    if (kind === 'ignorable') { this.#advance(event); return true; }
    this.#validateContent(event); // shape-checked before any state change
    this.#advance(event);
    return true;
  }

  get cursor() { return this.#cursor; }
  get status() { return this.#status; }
  get version() { return `${this.#attempt}:${this.#cursor}:${this.#revision}:${this.#status}`; }

  interact(pending, status) {
    this.pending = pending;
    this.#tool = status;
    this.#revision++;
  }

  snapshot(writer = true) {
    return {
      messages: this.#messages.map(m => ({ id: m.id, role: m.role, text: m.text })),
      cursor: this.#cursor,
      attempt: this.#attempt,
      revision: this.#revision,
      draft: this.#draft,
      status: this.#status,
      ...(this.#mode === 'standard' && { tool: this.#tool, pending: writer ? this.pending : null }),
    };
  }

  #classify(event) {
    if (['turn/start', 'user/message', 'assistant/message', 'turn/end'].includes(event.type)) return 'content';
    if (IGNORABLE.has(event.type)) return 'ignorable';
    if (this.#mode === 'standard') {
      if (event.type === 'approval/asked' && event.data.toolName === 'format_note') return 'ignorable';
      if (['approval/decided', 'tool/result', 'tool/call'].includes(event.type)) return 'ignorable';
    }
    return event.ignorable === true && !SUSPECT.test(event.type) ? 'ignorable' : 'suspect';
  }

  #validateContent(event) {
    const { type, data } = event;
    if (type === 'turn/start' || type === 'turn/end') {
      if (!Number.isSafeInteger(data.turn)) throw new Error('invalid turn');
    }
    if (type === 'user/message' && (!data.source || typeof data.source !== 'object')) throw new Error('invalid user message');
    if (type === 'assistant/message' && (!data.message || typeof data.message !== 'object')) throw new Error('invalid assistant message');
    if (type === 'turn/end' && (!data.reason || typeof data.reason !== 'object')) throw new Error('invalid reason');
  }

  #advance(event) {
    const { seq } = event;
    if (seq - this.#cursor >= WINDOW) throw new Error('seq window exceeded');
    if (!this.#pending.has(seq)) this.#pending.set(seq, event);
    for (;;) {
      const next = this.#pending.get(this.#cursor);
      if (!next) break;
      this.#pending.delete(this.#cursor);
      this.#apply(next);
      this.#cursor = this.#cursor + 1;
    }
  }

  #apply(event) {
    const { type, seq, data } = event;
    if (type === 'turn/start') {
      if (!this.#open) {
        this.#turn = data.turn;
        this.#tool = null;
        this.#open = true;
        this.#answered = false;
        this.#draft = '';
        this.#status = 'running';
      }
      return;
    }
    if (type === 'tool/call') this.#tool = data.name === 'format_note' ? 'processing' : 'refused';
    if (type === 'approval/decided') {
      this.#tool = data.outcome === 'allowed-once' ? 'approved' : data.outcome === 'rejected' ? 'declined' : 'cancelled';
    }
    if (type === 'user/message') {
      // Only genuine user prompts; runtime reminders and spliced system
      // content carry a different source kind and never become messages.
      if (data.source.kind !== 'user') return;
      const value = text(data.content);
      if (value) this.#messages.push({ id: String(seq), role: 'user', text: value });
      return;
    }
    if (type === 'assistant/message') {
      if (!this.#open || data.turn !== this.#turn) return; // stale correlation
      const value = text(data.message.content);
      this.#answered = !!value;
      this.#draft = '';
      if (value) this.#messages.push({ id: String(seq), role: 'assistant', text: value });
      return;
    }
    if (type === 'turn/end') {
      if (!this.#open || data.turn !== this.#turn) return; // stale terminal
      this.#open = false;
      const kind = data.reason.kind;
      this.#status = kind === 'completed' && this.#answered ? 'completed' : kind === 'aborted' ? 'aborted' : 'failed';
      this.#draft = '';
      this.#turn = null;
    }
  }
}
