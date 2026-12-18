// Pure projection for Chat and restricted Standard. Normalizes rc.1 worker
// frames (session.event and delta) from ONE session into a detached,
// display-safe Snapshot per packages/contracts/chat.ts. No HTTP, no SSE, no
// native IDs, no raw envelope exposure; every emitted field is presentation
// data only. Chat has no tools or approvals: unknown interactive events are
// refused, only explicitly harmless echoes advance silently. The durable
// cursor survives restarts; the transient draft never enters durable history.
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { snapshot as snapshotSchema, type Snapshot } from '../contracts/chat.js';

// Bounded tolerance for out-of-order delivery; beyond this the feed is
// untrustworthy and the frame is rejected instead of buffered forever.
const WINDOW = 64;
// Durable history is capped by the contract; nothing past it is retained.
const HISTORY = 128;
const TEXT = 8192;
// Harmless configuration/runtime echoes: advance the cursor, expose nothing.
// Static table of known-benign event kinds; membership only.
const IGNORABLE: Record<string, true> = {
  'permission/preset': true, 'sandbox/mode': true, 'approval/policy': true,
  'session/end-seed': true, 'agent/inbox/spliced': true, 'step/start': true,
  'step/end': true, 'request/header': true, 'request/context': true,
  'session/title': true, 'system/message': true, 'assistant/attempt': true,
};
// Content events are the only ones that may change the transcript.
const CONTENT: Record<string, true> = {
  'turn/start': true, 'user/message': true, 'assistant/message': true, 'turn/end': true,
};
// Anything unknown that smells like an interactive or approval/policy request
// must never be guessed at; the feed owner decides. The exact ignorable
// echoes above stay harmless regardless of their names.
const SUSPECT = /request|approval|permission|policy|interactive|confirm|prompt|question|tool|challenge/i;
// Turn/end reasons verified against rc.1 evidence: completed and user
// cancellation (ADR-002, M24 transport receipt). Anything else is a failure.
const REASON = /^(?:completed|aborted|error|blocked|max-tokens|interrupted)$/;

type Message = { id: string; role: 'user' | 'assistant'; text: string };
type PendingEvent = { type: string; seq: number; data: Record<string, unknown> };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  let out = '';
  for (const block of blocks) {
    if (isObject(block) && block.type === 'text' && typeof block.text === 'string') out += block.text;
  }
  return out;
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

// rc.1 can abort during pre-step, before user/message exists. For that
// case only, require the exact queued input, its claim and a user abort
// in the same turn. Never turn an inbox record into transcript content.
export class PromptProof {
  #queued = false;
  #turn: number | undefined;
  #claimed = false;
  #identified = false;

  constructor(private readonly id: string) {}

  observe(event: SessionEvent): void {
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      if (this.#identified || (this.#queued && event.data.id !== this.id)) throw new Error('unexpected prompt');
      this.#identified = event.data.id === this.id;
    } else if (event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn') {
      const { start, inserted, removedCount, outcome } = event.data;
      if (this.#queued) {
        if (!this.#turn || this.#claimed || start !== 0 || removedCount !== 1 || outcome || inserted.length) {
          throw new Error('unexpected claim');
        }
        this.#claimed = true;
      } else if (start === 0 && !removedCount && inserted.length === 1 && inserted[0]?.id === this.id) {
        this.#queued = true;
      }
    } else if (event.type === 'turn/start') {
      if (this.#identified || this.#turn !== undefined) throw new Error('unexpected turn');
      if (this.#queued) this.#turn = event.data.turn;
    } else if (event.type === 'turn/end' && this.#queued) {
      const { turn, reason } = event.data;
      if (this.#claimed && turn === this.#turn && reason.kind === 'aborted' && reason.reason.kind === 'user') {
        this.#identified = true;
      }
      this.#queued = false;
    }
  }

  verify(): void {
    if (!this.#identified) throw new Error('missing durable prompt');
  }
}

export class Projection {
  constructor(private readonly preset: 'chat' | 'standard' = 'chat') {}
  #status: Snapshot['status'] = 'running';
  #cursor = 0;          // next durable seq
  #draft = '';          // live assistant text only, never durable
  #draftRevision = 0;   // last applied 1-based delta revision
  #open = false;        // a turn is currently awaiting its terminal
  #turn = 0;            // open turn number, correlated from turn/start
  // rc.1 can persist partial assistant text before an aborted turn/end.
  // Only a matching completed terminal promotes it to a public answer.
  #answer: Message | undefined;
  #messages: Message[] = [];
  #pending = new Map<number, PendingEvent>(); // seq -> event awaiting a contiguous drain

  // Start the next turn after a cold replay: the transcript and cursor are
  // durable and stay; only the live attempt state restarts.
  begin(): void {
    this.#status = 'running';
    this.#open = false;
    this.#answer = undefined;
    this.#draft = '';
    this.#draftRevision = 0;
  }

  // Worker loss outside any terminal event. Terminal-safe and never revives.
  fail(): void {
    this.#status = 'failed';
    this.#open = false;
    this.#draft = '';
  }

  // Accepts one frame from the single session this projection was scoped to.
  // Throws on malformed frames, sequence gaps beyond the window and suspect
  // unknown interactive events; harmless duplicates and stale turns are no-ops.
  push(event: unknown): void {
    if (!isObject(event) || (event.method !== 'session.event' && event.method !== 'delta')) {
      throw new Error('unknown frame');
    }
    const params = event.params;
    if (!isObject(params)) throw new Error('unknown frame');
    if (this.#status === 'failed') return; // worker loss is terminal
    if (event.method === 'delta') {
      if (!this.#open || this.#answer || this.#status !== 'running') return;
      const revision = params.revision;
      if (revision !== undefined && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)) {
        throw new Error('invalid revision');
      }
      const next = revision ?? this.#draftRevision + 1;
      if (next <= this.#draftRevision) return; // duplicate delivery
      if (next !== this.#draftRevision + 1 || typeof params.text !== 'string') throw new Error('invalid delta');
      this.#draftRevision = next;
      this.#draft = clip(this.#draft + params.text, TEXT);
      return;
    }
    const raw = params.event;
    if (!isObject(raw) || typeof raw.type !== 'string' || typeof raw.seq !== 'number' ||
        !Number.isSafeInteger(raw.seq) || raw.seq < 0 || !isObject(raw.data)) {
      throw new Error('invalid event');
    }
    const ignorable = raw.ignorable === true && !SUSPECT.test(raw.type);
    const frame: PendingEvent = { type: raw.type, seq: raw.seq, data: raw.data };
    if (frame.seq < this.#cursor) return; // replay of applied history
    if (Object.hasOwn(IGNORABLE, frame.type)) { this.#advance(frame); return; }
    // Only audited native echoes, never requests. The scoped Cordis
    // waterfalls, not replayed log entries, are the sole interaction source.
    if (this.preset === 'standard' && (
      (frame.type === 'tool/call' && (frame.data.name === 'format_note' || frame.data.name === 'subagent')) ||
      frame.type === 'tool/result' ||
      (frame.type === 'approval/asked' && frame.data.toolName === 'format_note') ||
      (frame.type === 'approval/decided' && ['allowed-once', 'rejected', 'cancelled', 'unavailable'].includes(String(frame.data.outcome)))
    )) { this.#advance(frame); return; }
    if (!Object.hasOwn(CONTENT, frame.type)) {
      if (ignorable) { this.#advance(frame); return; }
      throw new Error('interactive request refused');
    }
    this.#validate(frame); // shape-checked before any state change
    this.#advance(frame);
  }

  // Returns a fresh, contract-shaped snapshot; mutating it never touches state.
  snapshot(): Snapshot {
    const result = {
      cursor: this.#cursor,
      messages: this.#messages,
      draft: this.#draft,
      status: this.#status,
    };
    return snapshotSchema.parse(result);
  }

  #advance(event: PendingEvent): void {
    if (event.seq - this.#cursor >= WINDOW) throw new Error('seq window exceeded');
    if (!this.#pending.has(event.seq)) this.#pending.set(event.seq, event);
    for (;;) {
      const next = this.#pending.get(this.#cursor);
      if (!next) break;
      this.#pending.delete(this.#cursor);
      this.#apply(next);
      this.#cursor += 1;
    }
  }

  #validate(event: PendingEvent): void {
    const { type, data } = event;
    if (type === 'turn/start' || type === 'turn/end') {
      const turn = data.turn;
      if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 1) throw new Error('invalid turn');
    }
    if (type === 'user/message' && !isObject(data.source)) throw new Error('invalid user message');
    if (type === 'assistant/message' && !isObject(data.message)) throw new Error('invalid assistant message');
    if (type === 'turn/end') {
      const reason = data.reason;
      if (!isObject(reason) || typeof reason.kind !== 'string' || !REASON.test(reason.kind)) {
        throw new Error('invalid reason');
      }
    }
  }

  #apply(event: PendingEvent): void {
    const { type, seq, data } = event;
    if (type === 'turn/start') {
      if (!this.#open) {
        const turn = data.turn;
        if (typeof turn === 'number') this.#turn = turn; // #validate already enforced this
        this.#open = true;
        this.#answer = undefined;
        this.#draft = '';
        this.#draftRevision = 0;
        this.#status = 'running';
      }
      return;
    }
    if (type === 'user/message') {
      // Only genuine user prompts; runtime reminders and spliced system
      // content carry a different source kind and never become messages.
      const source = data.source;
      if (!isObject(source) || source.kind !== 'user') return;
      const value = text(data.content);
      if (value) this.#pushMessage({ id: String(seq), role: 'user', text: clip(value, TEXT) });
      return;
    }
    if (type === 'assistant/message') {
      if (!this.#open || data.turn !== this.#turn) return; // stale correlation
      const message = data.message;
      const value = text(isObject(message) && !data.interrupted ? message.content : undefined);
      this.#answer = value ? { id: String(seq), role: 'assistant', text: clip(value, TEXT) } : undefined;
      this.#draft = '';
      return;
    }
    if (type === 'turn/end') {
      if (!this.#open || data.turn !== this.#turn) return; // stale terminal
      this.#open = false;
      const reason = data.reason;
      const kind = isObject(reason) && typeof reason.kind === 'string' ? reason.kind : '';
      if (kind === 'completed' && this.#answer) {
        this.#pushMessage(this.#answer);
        this.#status = 'completed';
      } else {
        this.#status = kind === 'aborted' ? 'aborted' : 'failed';
      }
      this.#answer = undefined;
      this.#draft = '';
      this.#turn = 0;
    }
  }

  #pushMessage(message: Message): void {
    this.#messages.push(message);
    if (this.#messages.length > HISTORY) this.#messages.splice(0, this.#messages.length - HISTORY);
  }
}