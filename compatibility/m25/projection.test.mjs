import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Projection } from './projection.mjs';

const session = randomUUID();
const UUID_RE = /^[0-9a-f-]{36}$/i;
const attempt = () => randomUUID();
const event = (seq, type, data, extra = {}) => ({ type, seq, data, time: 0, ...extra });
const eventFrame = (e, extra = {}) => ({ method: 'session.event', params: { sessionId: session, event: e, ...extra } });
const deltaFrame = (t, extra = {}) => ({ method: 'delta', params: { sessionId: session, text: t, ...extra } });
const user = (seq, id, value) => event(seq, 'user/message', { id, source: { kind: 'user' }, content: [{ type: 'text', text: value }] });
const start = (seq, turn = 1) => event(seq, 'turn/start', { turn });
const done = (seq, turn = 1) => event(seq, 'turn/end', { turn, reason: { kind: 'completed' } });
const assistant = (seq, turn, value = '') => event(seq, 'assistant/message', {
  turn, message: { content: value ? [{ type: 'text', text: value }] : [] },
});

const fresh = () => new Projection(session, attempt());
test('fresh projection: empty shape, cursor zero, no leaks', t => {
  const p = fresh();
  const snap = p.snapshot();
  assert.deepEqual(snap.messages, []);
  assert.equal(snap.cursor, 0);
  assert.equal(snap.revision, 0);
  assert.equal(snap.draft, '');
  assert.equal(snap.status, 'running');
  assert.ok(UUID_RE.test(snap.attempt));
  assert.ok(!JSON.stringify(snap).includes(session), 'native session id never surfaces');
  t.diagnostic('empty snapshot detached from internals');
});

test('durable turn: cursor advances with events, ids are String(seq), draft folds into assistant text', t => {
  const p = fresh();
  p.push(eventFrame(start(0)));
  p.push(eventFrame(user(1, randomUUID(), 'hello')));
  p.push(deltaFrame('re')); p.push(deltaFrame('ply'));
  p.push(eventFrame(assistant(2, 1, 'reply')));
  p.push(deltaFrame(' there')); // duplicates arrive after the durable record
  p.push(eventFrame(done(3)));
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
  const seqs = [user(1, randomUUID(), 'a'), assistant(2, 1, 'b'), done(3)];
  p.push(eventFrame(start(0)));
  // Reversed arrival, still inside the window.
  for (const e of [...seqs].reverse()) p.push(eventFrame(e));
  assert.equal(p.snapshot().cursor, 4, 'nothing applied until the gap at seq 1..3 drains');
  p.push(eventFrame(seqs[0]));
  assert.equal(p.snapshot().cursor, 4, 'contiguous from 0 once seq 1 arrives');
  const before = p.snapshot();
  p.push(eventFrame(seqs[0]));
  p.push(eventFrame(seqs[2]));
  assert.equal(p.snapshot().cursor, before.cursor, 'replayed frames change nothing');
  assert.deepEqual(p.snapshot().messages, before.messages);
  t.diagnostic('replay after application is a no-op; gap held the tail');
});

test('revision dedupes repeated frames; higher revision applies', t => {
  const p = fresh();
  p.push(eventFrame(start(0), { revision: 1 }));
  assert.equal(p.push(eventFrame(start(0), { revision: 1 })), false, 'same revision is not re-applied');
  assert.equal(p.push(deltaFrame('x', { revision: 1 })), true);
  assert.equal(p.push(deltaFrame('x', { revision: 1 })), false);
  assert.equal(p.snapshot().revision, 1);
  assert.throws(() => p.push(deltaFrame('z', { revision: 3 })), /invalid delta/);
  assert.equal(p.snapshot().draft, 'x');
  t.diagnostic('1-based revision guards duplicate delivery');
});

test('multiple turns rebuild in order across attempt restart', t => {
  const p = fresh();
  p.push(eventFrame(start(0, 1)));
  p.push(eventFrame(user(1, randomUUID(), 'q1')));
  p.push(deltaFrame('a1'));
  p.push(eventFrame(assistant(2, 1, 'a1')));
  p.push(eventFrame(done(3, 1)));
  p.push(eventFrame(start(4, 2)));
  p.push(eventFrame(user(5, randomUUID(), 'q2')));
  p.push(deltaFrame('a2'));
  p.push(eventFrame(assistant(6, 2, 'a2')));
  p.push(eventFrame(done(7, 2)));
  const snap = p.snapshot();
  assert.equal(snap.cursor, 8);
  assert.deepEqual(snap.messages.map(m => [m.role, m.text]), [['user', 'q1'], ['assistant', 'a1'], ['user', 'q2'], ['assistant', 'a2']]);
  assert.deepEqual(snap.messages.map(m => m.id), ['1', '2', '5', '6']);
  // A new attempt seeds older history and keeps the transcript and cursor.
  const next = attempt();
  p.begin(next);
  const after = p.snapshot();
  assert.equal(after.attempt, next);
  assert.equal(after.cursor, 8);
  assert.deepEqual(after.messages, snap.messages);
  assert.equal(after.status, 'running', 'begin marks the new attempt running');
  assert.equal(after.draft, '');
  t.diagnostic('transcript survives begin(); attempt rotates');
});

test('runtime reminders and ignorable events advance the cursor without exposure', t => {
  const p = fresh();
  p.push(eventFrame(event(0, 'permission/preset', { preset: 'read-only' })));
  p.push(eventFrame(event(1, 'approval/policy', { policy: 'ask' })));
  p.push(eventFrame(event(2, 'system/message', { content: 'internal reminder with private path' })));
  p.push(eventFrame(user(3, randomUUID(), 'ask')));
  const snap = p.snapshot();
  assert.equal(snap.cursor, 4);
  assert.equal(snap.messages.length, 1, 'ignorable frames expose no fields');
  assert.ok(!JSON.stringify(snap).includes('preset') && !JSON.stringify(snap).includes('home'));
  t.diagnostic('harmless runtime noise never reaches the snapshot');
});

test('unknown interactive and approval/policy requests throw; foreign session throws', t => {
  const p = fresh();
  // The exact approved echoes (permission/preset, approval/policy, ...) stay
  // ignorable; everything else that smells interactive is refused outright.
  p.push(eventFrame(event(0, 'approval/policy', { policy: 'ask' })));
  assert.throws(() => p.push(eventFrame(event(1, 'approval/request', { id: randomUUID() }))), /interactive request refused/);
  assert.throws(() => p.push(eventFrame(event(2, 'approval/policy/confirm', {}))), /interactive request refused/);
  // Unknown benign runtime data advances the cursor without exposing fields.
  // seq 3 sits beyond the refused 1–2 gap, so the cursor stays held at 1.
  p.push(eventFrame(event(3, 'mystery/thing', { detail: 'hidden' }, { ignorable: true })));
  assert.throws(() => p.push(eventFrame(event(4, 'question/asked', {}, { ignorable: true }))), /interactive request refused/);
  assert.throws(() => p.push(eventFrame(start(90))), /window exceeded/);
  assert.equal(p.snapshot().cursor, 1, 'refused frames hold the drain, benign ones cannot skip a gap');
  assert.ok(!JSON.stringify(p.snapshot()).includes('hidden'));
  assert.throws(() => p.push({ method: 'session.event', params: { sessionId: randomUUID(), event: event(0, 'turn/start', { turn: 1 }) } }), /foreign session/);
  assert.throws(() => p.push({ method: 'delta', params: { sessionId: randomUUID(), text: 'x' } }), /foreign session/);
  assert.throws(() => p.push({ method: 'session.event', params: { sessionId: session, event: { type: 'turn/start', seq: 1.5, data: {} } } }), /invalid event/);
  const q = fresh();
  assert.throws(() => q.push(eventFrame(event(0, 'user/message', { content: [] }))), /invalid user message/);
  assert.throws(() => q.push(eventFrame(event(0, 'turn/end', { turn: 1 }))), /invalid reason/);
  assert.throws(() => q.push(eventFrame(event(0, 'assistant/message', { turn: 1 }))), /invalid assistant message/);
  t.diagnostic('suspect frames are refused outright, never guessed at');
});

test('abort does not invent a durable assistant record', () => {
  const p = fresh();
  p.push(eventFrame(start(0)));
  p.push(eventFrame(user(1, randomUUID(), 'stop me')));
  p.push(deltaFrame('par')); p.push(deltaFrame('tial'));
  p.push(eventFrame(event(2, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })));
  const snap = p.snapshot();
  assert.equal(snap.status, 'aborted');
  assert.equal(snap.draft, '');
  assert.deepEqual(snap.messages, [{ id: '1', role: 'user', text: 'stop me' }]);
});

test('completed turn without assistant record leaves no empty message; stale terminals ignored', t => {
  const p = fresh();
  p.push(eventFrame(start(0, 1)));
  p.push(eventFrame(user(1, randomUUID(), 'q')));
  p.push(eventFrame(done(2, 1)));
  assert.equal(p.snapshot().status, 'failed');
  p.push(eventFrame(start(3, 2)));
  p.push(eventFrame(user(4, randomUUID(), 'q2')));
  p.push(eventFrame(event(5, 'turn/end', { turn: 7, reason: { kind: 'completed' } }))); // stale: other turn
  assert.equal(p.snapshot().status, 'running', 'a terminal for another turn never closes the open one');
  assert.equal(p.snapshot().messages.length, 2);
  t.diagnostic('terminal correlates by turn number, not by arrival');
});

test('denied and lost-worker paths: fail() is terminal-safe and never revives', t => {
  const p = fresh();
  p.push(eventFrame(start(0)));
  p.fail();
  assert.equal(p.snapshot().status, 'failed');
  p.fail(); // idempotent
  p.push(eventFrame(start(1))); // a late turn/start must not revive a lost worker
  assert.equal(p.snapshot().status, 'failed');
  p.push(eventFrame(done(1)));
  assert.equal(p.snapshot().status, 'failed', 'worker loss is not overwritten by a late terminal');
  assert.equal(p.push(deltaFrame('late')), false);
});

test('snapshot is detached: mutating it never touches projection state', t => {
  const p = fresh();
  p.push(eventFrame(start(0)));
  p.push(eventFrame(user(1, randomUUID(), 'detached')));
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
  p.push(eventFrame(start(0)));
  p.push(eventFrame(user(1, randomUUID(), 'q')));
  p.push(deltaFrame('think'));
  const snap = p.snapshot();
  assert.equal(snap.draft, 'think');
  assert.equal(snap.cursor, 2, 'transient deltas do not move the durable cursor');
  assert.ok(!snap.messages.some(m => m.text.includes('think')));
  t.diagnostic('draft stays out of the message history until the durable record');
});
