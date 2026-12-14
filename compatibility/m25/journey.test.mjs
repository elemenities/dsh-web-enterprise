import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { publish } from './application.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { laboratory } from './lab.mjs';
import { prompt, signIn, stream, terminal, until } from './client.mjs';

const list = '/conversations';
const texts = state => state.messages.map(m => m.text);
const verifyRoute = (worker, count) => {
  const request = worker.observations.find(o => o.kind === 'request');
  assert.equal(request.preset, 'chat');
  assert.equal(request.users, count);
  assert.equal(request.registered, false);
  assert.ok(request.tools.every(tool => ['web_fetch', 'web_search'].includes(tool)));
  assert.equal(request.model, 'local');
  assert.equal(request.provider, 'm24');
};

test('two domains: one first send despite concurrent retry, streams rejoin, native cold history and follow-up', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab), bob = await signIn(lab, 'bob'), admin = await signIn(lab, 'admin');
  assert.deepEqual(await alice.api(list), { items: [], next: null });
  const one = prompt('first private prompt');
  const create = () => alice.api(list, 'POST', one);
  const [{ id }, duplicate] = await Promise.all([create(), create()]);
  assert.equal(duplicate.id, id);
  const base = `${list}/${id}`;
  const run = lab.chat.live(id);
  const feed = stream(await alice.raw(base + '/events'));
  const delta = await until(feed, s => s.draft === 'reply:');
  assert.ok(delta.revision > 0);
  await feed.return();
  const answer = await terminal(alice, id, 'completed', delta.eventId);
  assert.deepEqual(texts(answer), [one.text, 'reply:' + one.text]);
  assert.equal(answer.attempt, delta.attempt);
  assert.ok(answer.cursor > delta.cursor);
  verifyRoute(run.worker, 1);
  assert.equal(lab.db.prepare('SELECT phase FROM intent').get().phase, 'completed');
  assert.equal(lab.supervisor.size, 1);
  await alice.api(list, 'POST', { ...one, text: 'changed' }, 409);
  await alice.api(base + '/messages', 'POST', one, 409);
  await alice.api(base, 'PATCH', { mode: 'standard' }, 400);
  await alice.api(base + '/events?token=discard', 'GET', undefined, 400);
  await alice.api(base + '/events', 'GET', undefined, 409, { 'last-event-id': `${randomUUID()}:1` });
  for (const actor of [bob, admin]) {
    const expected = actor === admin ? 403 : 404;
    for (const [suffix, method, payload] of [['/history', 'GET'], ['/events', 'GET'], ['/cancel', 'POST', {}],
      ['/messages', 'POST', prompt('forbidden')], ['', 'PATCH', { title: 'no' }], ['', 'PATCH', { archived: true }], ['', 'DELETE', {}]]) {
      await actor.api(base + suffix, method, payload, expected);
    }
  }
  assert.deepEqual(await bob.api(list + '?q=private'), { items: [], next: null });
  const other = await bob.api(list, 'POST', { ...one, text: 'another domain' });
  const otherRun = lab.chat.live(other.id);
  assert.notEqual(other.id, id);
  assert.deepEqual(texts(await terminal(bob, other.id)), ['another domain', 'reply:another domain']);
  assert.notEqual(otherRun.worker.store, run.worker.store);
  assert.notEqual(otherRun.worker.observations[0].uid, run.worker.observations[0].uid);
  await alice.api(`${list}/${other.id}/history`, 'GET', undefined, 404);
  // Remove the entire Cordis control plane and exercise the existing M24
  // profile on the stopped, owned volume before bringing the API back up.
  const mapping = lab.db.prepare('SELECT id,owner,tenant,native,store FROM conversations WHERE id=?').get(id);
  await lab.stop();
  const previousProfile = await lab.supervisor.find({ tenant: mapping.tenant, user: mapping.owner }, mapping).launch();
  try {
    const receipt = await previousProfile.call('resume');
    assert.equal(receipt.sessionId, mapping.native);
    assert.equal(receipt.preset, 'chat');
    assert.equal(receipt.registered, false);
    const { events } = await previousProfile.call('page', { offset: 0, limit: 64 });
    const requests = events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].data.content[0].text, one.text);
  } finally { await previousProfile.stop(); }
  await lab.restart();
  assert.deepEqual(lab.db.prepare('SELECT id,owner,tenant,native,store FROM conversations WHERE id=?').get(id), mapping);
  await alice.api('/me', 'GET', undefined, 401);
  const returning = await signIn(lab);
  assert.deepEqual(await returning.api(list, 'POST', one), { id }, 'recover lost acknowledgement after restart');
  assert.equal(lab.supervisor.size, 2);
  const cold = await returning.api(base + '/history');
  assert.deepEqual(cold.messages, answer.messages);
  assert.equal(cold.attempt, answer.attempt);
  const again = prompt('continue here');
  const follow = () => returning.api(base + '/messages', 'POST', again);
  assert.deepEqual(await follow(), { id });
  const nextRun = lab.chat.live(id);
  const next = await terminal(returning, id);
  verifyRoute(nextRun.worker, 2);
  assert.notEqual(run.worker.name, nextRun.worker.name);
  assert.equal(run.worker.session, nextRun.worker.session);
  assert.deepEqual(texts(next), [...texts(answer), again.text, 'reply:' + again.text]);
  assert.equal(new Set(next.messages.map(m => m.id)).size, 4);
  assert.deepEqual(await follow(), { id });
  assert.deepEqual((await returning.api(base + '/history')).messages, next.messages);
  await returning.api(base, 'PATCH', { title: 'Later' });
  await returning.api(base, 'PATCH', { archived: true });
  assert.deepEqual(await returning.api(list), { items: [], next: null });
  await returning.api(base + '/messages', 'POST', prompt('denied'), 409);
  assert.deepEqual(await returning.api(list + '?archived=true'), { items: [{ id, title: 'Later', archived: true }], next: null });
  await returning.api(base, 'PATCH', { archived: false });
  await returning.api(base, 'DELETE', {});
  await returning.api(base + '/history', 'GET', undefined, 404);
  await returning.api(list, 'POST', one, 404);
  assert.equal(lab.supervisor.size, 2, 'tombstone, not erasure');
  const audit = lab.db.prepare('SELECT * FROM audit').all();
  assert.ok(audit.some(row => row.action === 'turn' && row.outcome === 'completed' && row.resource === id));
  assert.ok(audit.some(row => row.action === 'history' && row.outcome === 'not_found'));
  for (const value of [one.text, one.key, returning.cookie, returning.me.csrf, run.worker.store, run.worker.session, 'Later']) {
    assert.ok(!JSON.stringify(audit).includes(value));
  }
});

async function held(lab, actor) {
  const input = prompt('cancel');
  const { id } = await actor.api(list, 'POST', input);
  const base = `${list}/${id}`;
  const feed = stream(await actor.raw(base + '/events'));
  await until(feed, s => s.draft === 'reply:');
  return { id, input, base, feed, run: lab.chat.live(id) };
}

test('held turn: bounded subscribers, cancel while a reader is idle, no duplicated answer', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab);
  const { id, base, feed } = await held(lab, alice);
  const idle = await Promise.all(Array.from({ length: 11 }, () => alice.raw(base + '/events')));
  await alice.api(base + '/events', 'GET', undefined, 429);
  await alice.api(base + '/messages', 'POST', prompt('wait'), 409);
  await alice.api(base, 'DELETE', {}, 409);
  await alice.api(base + '/cancel', 'POST', {});
  const end = await until(feed, s => s.status === 'aborted');
  assert.equal(end.draft, '');
  assert.equal((await feed.next()).done, true);
  for (const response of idle) await response.body.cancel();
  await alice.api(base + '/cancel', 'POST', {}, 409);
  assert.deepEqual((await terminal(alice, id, 'aborted')).messages, end.messages);
});

test('group loss closes a live stream, stops the worker, refuses pending work and preserves ownership', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab);
  const { base, id, feed, run } = await held(lab, alice);
  lab.directory.change(lab.provider.issuer, 'alice', { group: 'removed' });
  assert.deepEqual((await feed.next()).value, { eventId: undefined, status: 'denied' });
  assert.equal((await feed.next()).done, true);
  await run.worker.closed;
  await alice.api(base + '/events', 'GET', undefined, 403);
  await alice.api(base + '/messages', 'POST', prompt('discard'), 403);
  await signIn(lab, 'alice', '', 403);
  lab.directory.change(lab.provider.issuer, 'alice', { group: 'employees' });
  const restored = await signIn(lab);
  assert.equal((await restored.api(list)).items[0].id, id);
  assert.equal(lab.supervisor.size, 1);
});

test('worker loss and model failure are terminal, retries reconcile without replay', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab);
  const { id, input, run, feed } = await held(lab, alice);
  await run.worker.kill();
  const result = await until(feed, state => state.status === 'failed');
  assert.equal(result.draft, '');
  assert.deepEqual(await alice.api(list, 'POST', input), { id });
  assert.equal(lab.supervisor.size, 1);
  const failed = await alice.api(list, 'POST', prompt('fixture:failure'));
  await terminal(alice, failed.id, 'failed');
  await alice.api(`${list}/${failed.id}/messages`, 'POST', prompt('no implicit resubmit'), 409);
  assert.equal(lab.supervisor.size, 2);
});

test('backpressure holds a single SSE snapshot until drain and cuts off stalled readers', async () => {
  const slow = new PassThrough({ highWaterMark: 8 });
  const id = randomUUID();
  const frame = { status: 'running', cursor: 17, draft: 'in flight' };
  const sent = publish(slow, id, frame);
  assert.equal(slow.writableNeedDrain, true);
  const text = slow.read().toString();
  assert.equal(await sent, true);
  assert.equal(text, `id: ${id}:17\ndata: ${JSON.stringify(frame)}\n\n`);
  slow.end();
  const stalled = new PassThrough({ highWaterMark: 8 });
  const deadline = setTimeout(() => stalled.destroy(new Error('unbounded writer')), 3000);
  try {
    assert.equal(await publish(stalled, id, frame), false);
    assert.equal(stalled.destroyed, true);
  } finally { clearTimeout(deadline); }
});

test('revocation during allocation does not publish a conversation or dispatch the prompt', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab);
  const pending = alice.api(list, 'POST', prompt('discard'), 403);
  for (let i = 0; !lab.supervisor.size && i < 100; i++) await delay(10);
  assert.equal(lab.supervisor.size, 1);
  lab.directory.change(lab.provider.issuer, 'alice', { disabled: true });
  await pending;
  assert.equal(lab.db.prepare('SELECT count(*) n FROM conversations').get().n, 0);
  assert.equal(lab.db.prepare('SELECT phase FROM intent').get().phase, 'reserved');
});
