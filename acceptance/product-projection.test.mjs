// M33.B product projection oracle. Runs against the compiled product module
// only; no lab, lib/ or legacy module is imported. Frames mirror the verified
// rc.1 worker feed (session.event + delta, ADR-002 / M24 transport receipts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Projection, PromptProof } from './a/source/compiled/packages/dsh-compat/projection.js';
import { snapshot as snapshotSchema } from './a/source/compiled/packages/contracts/chat.js';

const event = (seq, type, data, extra = {}) => ({ type, seq, data, time: 0, ...extra });
const frame = e => ({ method: 'session.event', params: { event: e } });
const delta = (text, extra = {}) => ({ method: 'delta', params: { text, ...extra } });
const user = (seq, value) => event(seq, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: value }] });
const start = (seq, turn = 1) => event(seq, 'turn/start', { turn });
const done = (seq, turn = 1) => event(seq, 'turn/end', { turn, reason: { kind: 'completed' } });
const assistant = (seq, turn, value = '') => event(seq, 'assistant/message', {
  turn, message: { content: value ? [{ type: 'text', text: value }] : [] },
});
const fresh = () => new Projection();

test('only restricted Standard accepts note audit records, never an actionable replay', () => {
  const view = new Projection('standard');
  const note = frame(event(0, 'approval/asked', { toolName: 'format_note' }));
  assert.throws(() => fresh().push(note), /refused/);
  view.push(note);
  for (const [type, data] of [['approval/asked', { toolName: 'shell' }], ['approval/request', { toolName: 'format_note' }],
    ['tool/call', { name: 'shell' }], ['approval/decided', { outcome: 'always' }]]) {
    assert.throws(() => view.push(frame(event(1, type, data, { ignorable: true }))), /refused/);
  }
  assert.deepEqual(view.snapshot(), { cursor: 1, status: 'running', messages: [], draft: '' });
});

test('Stop before user/message requires a matching native inbox claim and user abort', () => {
  const id = randomUUID();
  const queue = event(0, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [{ id }] });
  const claim = event(2, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [], removedCount: 1 });
  const abort = event(3, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  const verify = (events, key = id) => {
    const proof = new PromptProof(key);
    const view = fresh();
    for (const e of events) { proof.observe(e); view.push(frame(e)); }
    proof.verify();
    return view.snapshot();
  };
  const early = [queue, start(1), claim, abort];
  assert.deepEqual(verify(early), { status: 'aborted', cursor: 4, draft: '', messages: [] });
  assert.throws(() => verify(early, randomUUID()), /missing durable prompt/);
  assert.throws(() => verify([...early, start(4, 2), done(5, 2)]), /unexpected turn/);
  assert.throws(() => verify([queue, start(1), { ...abort, seq: 2 }]), /missing durable prompt/);
  assert.throws(() => verify([...early.slice(0, 3), done(3)]), /missing durable prompt/);
  assert.throws(() => verify([...early.slice(0, 3), event(3, 'turn/end', { ...abort.data, turn: 2 })]), /missing durable prompt/);
  assert.throws(() => verify([...early.slice(0, 3), event(3, 'turn/end', {
    turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } },
  })]), /missing durable prompt/);
});

test('fresh projection: empty contract-shaped snapshot, no leaks', t => {
  const snap = fresh().snapshot();
  snapshotSchema.parse(snap); // contract shape holds from the first read
  assert.deepEqual(snap.messages, []);
  assert.equal(snap.cursor, 0);
  assert.equal(snap.draft, '');
  assert.equal(snap.status, 'running');
  assert.ok(!('attempt' in snap) && !('revision' in snap) && !('tool' in snap), 'no lab-only fields');
  t.diagnostic('empty snapshot conforms to packages/contracts/chat.ts');
});

test('durable turn: cursor advances with events, ids are String(seq), draft folds into the record', t => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'hello')));
  p.push(delta('re')); p.push(delta('ply'));
  p.push(frame(assistant(2, 1, 'reply')));
  p.push(delta(' there')); // duplicates arrive after the durable record
  p.push(frame(done(3)));
  const snap = p.snapshot();
  assert.equal(snap.cursor, 4);
  assert.deepEqual(snap.messages, [
    { id: '1', role: 'user', text: 'hello' },
    { id: '2', role: 'assistant', text: 'reply' },
  ]);
  assert.equal(snap.draft, '', 'draft is cleared when the durable record lands');
  assert.equal(snap.status, 'completed');
  t.diagnostic('deltas are transient; only the durable turn/end closes the turn');
});

test('bounded out-of-order and repeats drain contiguously and dedup safely', t => {
  const p = fresh();
  const seqs = [user(1, 'a'), assistant(2, 1, 'b'), done(3)];
  p.push(frame(start(0)));
  // Reversed arrival, still inside the window.
  for (const e of [...seqs].reverse()) p.push(frame(e));
  assert.equal(p.snapshot().cursor, 4, 'the contiguous run 1..3 drains once seq 0 is already applied');
  p.push(frame(seqs[0]));
  assert.equal(p.snapshot().cursor, 4, 're-applying seq 0 changes nothing');
  const before = p.snapshot();
  p.push(frame(seqs[0]));
  p.push(frame(seqs[2]));
  assert.equal(p.snapshot().cursor, before.cursor, 'replayed frames change nothing');
  assert.deepEqual(p.snapshot().messages, before.messages);
  t.diagnostic('replay after application is a no-op; gap held the tail');
});

test('delta revisions dedupe repeated frames; higher revision applies', t => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(delta('x', { revision: 1 }));
  p.push(delta('x', { revision: 1 }));
  assert.equal(p.snapshot().draft, 'x', 'same revision is not re-applied');
  p.push(delta('y', { revision: 2 }));
  assert.equal(p.snapshot().draft, 'xy');
  assert.throws(() => p.push(delta('z', { revision: 4 })), /invalid delta/);
  assert.throws(() => p.push(delta('z', { revision: 0 })), /invalid revision/);
  assert.throws(() => p.push(delta('z', { revision: '2' })), /invalid revision/);
  t.diagnostic('1-based revision guards duplicate delivery');
});

test('multiple turns rebuild in order across a restart; begin() keeps transcript and cursor', t => {
  const p = fresh();
  p.push(frame(start(0, 1)));
  p.push(frame(user(1, 'q1')));
  p.push(delta('a1'));
  p.push(frame(assistant(2, 1, 'a1')));
  p.push(frame(done(3, 1)));
  p.push(frame(start(4, 2)));
  p.push(frame(user(5, 'q2')));
  p.push(delta('a2'));
  p.push(frame(assistant(6, 2, 'a2')));
  p.push(frame(done(7, 2)));
  const snap = p.snapshot();
  assert.equal(snap.cursor, 8);
  assert.deepEqual(snap.messages.map(m => [m.role, m.text]), [['user', 'q1'], ['assistant', 'a1'], ['user', 'q2'], ['assistant', 'a2']]);
  assert.deepEqual(snap.messages.map(m => m.id), ['1', '2', '5', '6']);
  // Restart: seed older history, then start the next turn. Transcript and
  // cursor are durable and stay; only the live attempt state restarts.
  const q = fresh();
  for (const e of [start(0, 1), user(1, 'q1'), assistant(2, 1, 'a1'), done(3, 1)]) q.push(frame(e));
  q.begin();
  const after = q.snapshot();
  assert.equal(after.cursor, 4);
  assert.deepEqual(after.messages, snap.messages.slice(0, 2));
  assert.equal(after.status, 'running', 'begin marks the new attempt running');
  assert.equal(after.draft, '');
  q.push(frame(start(4, 2)));
  q.push(frame(user(5, 'q2')));
  q.push(frame(assistant(6, 2, 'a2')));
  q.push(frame(done(7, 2)));
  assert.deepEqual(q.snapshot().messages, snap.messages);
  t.diagnostic('transcript survives begin(); restart rebuilds the same history');
});

test('runtime reminders and ignorable events advance the cursor without exposure', t => {
  const p = fresh();
  p.push(frame(event(0, 'permission/preset', { preset: 'read-only' })));
  p.push(frame(event(1, 'approval/policy', { policy: 'ask' })));
  p.push(frame(event(2, 'system/message', { content: 'internal reminder with private path' })));
  p.push(frame(event(3, 'mystery/thing', { detail: 'hidden' }, { ignorable: true })));
  p.push(frame(user(4, 'ask')));
  const snap = p.snapshot();
  assert.equal(snap.cursor, 5);
  assert.equal(snap.messages.length, 1, 'ignorable frames expose no fields');
  assert.ok(!JSON.stringify(snap).includes('preset') && !JSON.stringify(snap).includes('hidden'));
  t.diagnostic('harmless runtime noise never reaches the snapshot');
});

test('unknown interactive and approval/policy requests throw; malformed frames throw', t => {
  const p = fresh();
  // The exact approved echoes (permission/preset, approval/policy, ...) stay
  // ignorable; everything else that smells interactive is refused outright.
  p.push(frame(event(0, 'approval/policy', { policy: 'ask' })));
  assert.throws(() => p.push(frame(event(1, 'approval/request', { id: randomUUID() }))), /interactive request refused/);
  assert.throws(() => p.push(frame(event(2, 'approval/policy/confirm', {}))), /interactive request refused/);
  assert.throws(() => p.push(frame(event(3, 'question/asked', {}, { ignorable: true }))), /interactive request refused/);
  assert.throws(() => p.push(frame(event(4, 'tool/approved', {}))), /interactive request refused/);
  assert.throws(() => p.push(frame(event(1, 'constructor', {}))), /interactive request refused/);
  assert.throws(() => p.push(frame(start(90))), /window exceeded/);
  assert.equal(p.snapshot().cursor, 1, 'refused frames hold the drain, benign ones cannot skip a gap');
  assert.ok(!JSON.stringify(p.snapshot()).includes('hidden'));
  // Malformed and unknown envelopes are refused, never buffered. Native inputs
  // are already scoped to one session by the worker channel, so extra fields
  // ride along and are ignored rather than treated as foreign.
  p.push({ method: 'session.event', params: { sessionId: randomUUID(), event: start(5) } });
  p.push({ method: 'delta', params: { sessionId: randomUUID(), text: 'x' } });
  assert.throws(() => p.push({ method: 'tool/call', params: {} }), /unknown frame/);
  assert.throws(() => p.push(null), /unknown frame/);
  assert.throws(() => p.push({ method: 'session.event' }), /unknown frame/);
  assert.throws(() => p.push(frame({ type: 'turn/start', seq: 1.5, data: {} })), /invalid event/);
  assert.throws(() => p.push(frame({ type: 'turn/start', seq: 2, data: [] })), /invalid event/);
  assert.throws(() => p.push(frame({ type: 'turn/start', seq: 2 })), /invalid event/);
  const q = fresh();
  assert.throws(() => q.push(frame(event(0, 'user/message', { content: [] }))), /invalid user message/);
  assert.throws(() => q.push(frame(event(0, 'turn/end', { turn: 1 }))), /invalid reason/);
  assert.throws(() => q.push(frame(event(0, 'turn/end', { turn: 1, reason: { kind: 'mystery' } }))), /invalid reason/);
  assert.throws(() => q.push(frame(event(0, 'assistant/message', { turn: 1 }))), /invalid assistant message/);
  assert.throws(() => q.push(frame(event(0, 'turn/start', { turn: 0 }))), /invalid turn/);
  t.diagnostic('suspect frames are refused outright, never guessed at');
});

test('a failed native attempt advances replay without exposing its raw stream', () => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'try')));
  p.push(frame(event(2, 'assistant/attempt', { turn: 1, step: 1, stream: [{ text: 'private' }] })));
  p.push(frame(event(3, 'turn/end', { turn: 1, reason: { kind: 'error' } })));
  assert.deepEqual(p.snapshot(), { status: 'failed', cursor: 4, draft: '',
    messages: [{ id: '1', role: 'user', text: 'try' }] });
});

test('a partial assistant record is not an answer on cancellation or failure', () => {
  for (const kind of ['aborted', 'error']) {
    const p = fresh();
    p.push(frame(start(0)));
    p.push(frame(user(1, 'stop me')));
    p.push(frame(assistant(2, 1, 'partial')));
    p.push(frame(event(3, 'turn/end', { turn: 1, reason: { kind } })));
    assert.deepEqual(p.snapshot().messages, [{ id: '1', role: 'user', text: 'stop me' }]);
  }
});

test('abort does not invent a durable assistant record', () => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'stop me')));
  p.push(delta('par')); p.push(delta('tial'));
  p.push(frame(event(2, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })));
  const snap = p.snapshot();
  assert.equal(snap.status, 'aborted');
  assert.equal(snap.draft, '');
  assert.deepEqual(snap.messages, [{ id: '1', role: 'user', text: 'stop me' }]);
  // A cancelled turn may be followed by a new one after begin().
  p.begin();
  p.push(frame(start(3, 2)));
  p.push(frame(user(4, 'again')));
  p.push(frame(assistant(5, 2, 'retry')));
  p.push(frame(done(6, 2)));
  const after = p.snapshot();
  assert.equal(after.status, 'completed');
  assert.deepEqual(after.messages.map(m => m.role), ['user', 'user', 'assistant']);
});

test('failed status: completed without assistant record, error terminal, and worker loss', t => {
  const p = fresh();
  p.push(frame(start(0, 1)));
  p.push(frame(user(1, 'q')));
  p.push(frame(done(2, 1)));
  assert.equal(p.snapshot().status, 'failed', 'a completed turn with no durable answer failed');
  p.push(frame(start(3, 2)));
  p.push(frame(user(4, 'q2')));
  p.push(frame(event(5, 'turn/end', { turn: 2, reason: { kind: 'error' } })));
  assert.equal(p.snapshot().status, 'failed', 'an error terminal is failed, not completed');
  const q = fresh();
  q.push(frame(start(0)));
  q.fail();
  assert.equal(q.snapshot().status, 'failed');
  q.fail(); // idempotent
  q.push(frame(start(1))); // a late turn/start must not revive a lost worker
  assert.equal(q.snapshot().status, 'failed');
  q.push(frame(done(1)));
  assert.equal(q.snapshot().status, 'failed', 'worker loss is not overwritten by a late terminal');
  q.push(delta('late'));
  assert.equal(q.snapshot().draft, '');
  t.diagnostic('terminal-safe loss and distinct failed turns');
});

test('stale terminals and cross-turn assistant records are ignored', t => {
  const p = fresh();
  p.push(frame(start(0, 1)));
  p.push(frame(user(1, 'q')));
  p.push(frame(event(2, 'turn/end', { turn: 7, reason: { kind: 'completed' } }))); // stale: other turn
  assert.equal(p.snapshot().status, 'running', 'a terminal for another turn never closes the open one');
  p.push(frame(assistant(3, 9, 'wrong turn'))); // stale: other turn
  assert.equal(p.snapshot().messages.length, 1);
  p.push(frame(done(4, 1)));
  assert.equal(p.snapshot().status, 'failed', 'the open turn still failed for lack of an answer');
  assert.equal(p.snapshot().messages.length, 1);
  t.diagnostic('terminal correlates by turn number, not by arrival');
});

test('only text: tool blocks, system sources and non-text content never surface', t => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'q')));
  p.push(frame(event(2, 'user/message', {
    source: { kind: 'system' }, content: [{ type: 'text', text: 'runtime reminder' }],
  })));
  p.push(frame(event(3, 'assistant/message', {
    turn: 1, message: { content: [{ type: 'tool_call', name: 'web_fetch' }, { type: 'text', text: 'answer' }] },
  })));
  p.push(frame(done(4)));
  const snap = p.snapshot();
  assert.deepEqual(snap.messages, [
    { id: '1', role: 'user', text: 'q' },
    { id: '3', role: 'assistant', text: 'answer' },
  ]);
  assert.ok(!JSON.stringify(snap).includes('reminder') && !JSON.stringify(snap).includes('web_fetch'));
  t.diagnostic('text-only projection drops systems and tools');
});

test('bounded history and text: oversized feeds clip to the contract without throwing', t => {
  const p = fresh();
  let seq = 0;
  for (let i = 1; i <= 100; i++) {
    p.push(frame(start(seq++, i)));
    p.push(frame(user(seq++, `m${i}`)));
    p.push(frame(assistant(seq++, i, 'x'.repeat(9000))));
    p.push(frame(done(seq++, i)));
  }
  const snap = p.snapshot();
  snapshotSchema.parse(snap); // stays contract-valid at the boundary
  assert.equal(snap.messages.length, 128, 'history stays bounded');
  assert.equal(snap.messages.at(-1).text.length, 8192, 'text stays bounded');
  assert.equal(snap.cursor, 400);
  t.diagnostic('bounded readers: overflow clips, never throws or grows');
});

test('snapshot is detached: mutating it never touches projection state', t => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'detached')));
  const a = p.snapshot();
  a.messages[0].text = 'tampered';
  a.messages.push({ id: '9', role: 'user', text: 'injected' });
  a.draft = 'x';
  const b = p.snapshot();
  assert.equal(b.messages.length, 1);
  assert.equal(b.messages[0].text, 'detached');
  assert.equal(b.draft, '');
  t.diagnostic('every snapshot is a fresh structure');
});

test('draft is live assistant text only and never durable', t => {
  const p = fresh();
  p.push(frame(start(0)));
  p.push(frame(user(1, 'q')));
  p.push(delta('think'));
  const snap = p.snapshot();
  assert.equal(snap.draft, 'think');
  assert.equal(snap.cursor, 2, 'transient deltas do not move the durable cursor');
  assert.ok(!snap.messages.some(m => m.text.includes('think')));
  t.diagnostic('draft stays out of the message history until the durable record');
});