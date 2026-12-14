import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { FirstSend } from './first-send.mjs';
import { sandbox } from './sandbox.mjs';

function scenario(t, text = 'first') {
  const path = join(mkdtempSync(join(process.env.M24_ROOT, 'work/intent-')), 'ledger.sqlite');
  const connect = () => {
    const db = new FirstSend(path);
    t.after(() => db.close());
    return db;
  };
  const request = { tenant: randomUUID(), user: randomUUID(), token: randomUUID(), text };
  return { path, request, connect };
}

async function race(path, request) {
  const barrier = new SharedArrayBuffer(4);
  const workers = [0, 1].map(() => new Worker(`
    const { workerData: {path, request, barrier, url}, parentPort } = require('node:worker_threads');
    import(url).then(({ FirstSend }) => {
      const db = new FirstSend(path);
      const ready = new Int32Array(barrier);
      parentPort.postMessage('ready');
      Atomics.wait(ready, 0, 0);
      parentPort.postMessage(db.reserve(request));
      db.close();
    });`, { eval: true, workerData: { path, request, barrier, url: new URL('./first-send.mjs', import.meta.url).href } }));
  const results = workers.map(async worker => {
    await once(worker, 'message');
    return once(worker, 'message');
  });
  // Release only after BOTH independent SQLite connections have opened.
  await Promise.all(workers.map(worker => once(worker, 'message')));
  Atomics.store(new Int32Array(barrier), 0, 1);
  Atomics.notify(new Int32Array(barrier), 0);
  return (await Promise.all(results)).map(([row]) => row);
}

async function prompts(worker) {
  const { events } = await worker.call('page', { offset: 0, limit: 64 });
  return events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user').map(e => e.data.id);
}

test('concurrent retry, scoped conflict, one allocation and bounded abandoned reservation cleanup', async t => {
  const { path, request, connect } = scenario(t);
  const [a, b] = await race(path, request);
  assert.equal(a.conversation, b.conversation);
  assert.equal(a.native, b.native);
  assert.equal(a.store, null);
  const db = connect(), second = connect();
  assert.throws(() => second.reserve({ ...request, text: 'changed' }), /payload conflict/);
  for (const field of ['tenant', 'user']) {
    assert.notEqual(db.reserve({ ...request, [field]: randomUUID() }).conversation, a.conversation);
  }
  const box = sandbox(t, { session: a.native });
  const worker = await box.launch();
  const first = db.writer(request, worker);
  const allocating = first.allocate();
  assert.throws(() => second.writer(request, worker), /already claimed/);
  assert.equal(first.own(await allocating), 'owned');
  assert.equal(second.published(request), undefined);
  const sending = first.dispatch();
  await assert.rejects(first.dispatch(), /stale/);
  await sending;
  assert.equal(await first.finish(), 'completed');
  assert.equal(second.published(request), a.conversation);
  assert.equal(second.published({ ...request, user: randomUUID() }), undefined);
  assert.equal(second.published({ ...request, tenant: randomUUID() }), undefined);
  assert.deepEqual(await prompts(worker), [a.message]);
  await worker.stop();
  for (let i = 0; i < 35; i++) db.reserve({ ...request, token: randomUUID() }, 1);
  assert.equal(db.expire(300_000), 0);
  assert.equal(db.expire(300_001), 32);
  assert.equal(db.expire(300_001), 3);
  assert.equal(db.expire(Number.MAX_SAFE_INTEGER), 2);
  assert.equal(second.published(request), a.conversation);
});

test('restart between allocation and ownership: cold evidence, stale writer fenced, lost receipt recovered once', async t => {
  const { request, connect } = scenario(t);
  const db = connect(), row = db.reserve(request);
  const box = sandbox(t, { session: row.native });
  const worker = await box.launch();
  const stale = db.writer(request, worker);
  const receipt = await stale.allocate();
  assert.equal(db.published(request), undefined);
  await worker.kill();
  const after = connect();
  const resumed = await box.launch();
  const takeover = after.writer(request, resumed);
  await assert.rejects(takeover.dispatch(), /reconcile/);
  assert.throws(() => stale.own(receipt), /stale/);
  assert.equal(await takeover.recover(), 'owned');
  await assert.rejects(stale.dispatch(), /stale/);
  assert.equal(after.published(request), undefined);
  await takeover.dispatch();
  // Native completion persisted; the service lost the reply before recording
  // the successful result. Do not call finish() or re-send on the next boot.
  await resumed.call('flush');
  await resumed.stop();
  const reopened = connect();
  const cold = await box.launch();
  const writer = reopened.writer(request, cold);
  assert.equal(await writer.recover(), 'completed');
  assert.equal(reopened.published(request), row.conversation);
  assert.throws(() => reopened.writer(request, cold), /terminal/);
  assert.deepEqual(await prompts(cold), [row.message]);
  assert.equal(cold.observations.filter(item => item.kind === 'request').length, 0);
  await cold.stop();
});

test('mismatched real allocation receipt and foreign volume cannot publish or prompt', async t => {
  const { request, connect } = scenario(t);
  const db = connect(), row = db.reserve(request);
  const [a, b, foreign] = await Promise.all([sandbox(t, { session: row.native }).launch(),
    sandbox(t, { uid: 41002 }).launch(), sandbox(t, { session: row.native, uid: 41002 }).launch()]);
  const writer = db.writer(request, a);
  await writer.allocate();
  const other = await b.call('create', { preset: 'chat' });
  assert.notEqual(other.sessionId, row.native);
  assert.equal(writer.own(other), 'blocked');
  await assert.rejects(writer.dispatch(), /stale/);
  assert.equal(db.published(request), undefined);
  assert.deepEqual(await prompts(a), []);
  assert.deepEqual(await prompts(b), []);
  assert.throws(() => db.writer(request, b), /invalid assignment/);
  assert.throws(() => db.writer(request, foreign), /invalid assignment/);
  await Promise.all([a.stop(), b.stop(), foreign.stop()]);
});

test('death after the first delta: uncertain partial send stays blocked across retries and cleanup', async t => {
  const { request, connect } = scenario(t, 'cancel');
  const db = connect(), row = db.reserve(request);
  const box = sandbox(t, { session: row.native });
  const worker = await box.launch();
  const writer = db.writer(request, worker);
  writer.own(await writer.allocate());
  const started = worker.nextDelta();
  await writer.dispatch();
  assert.equal((await started).text, 'reply:');
  await worker.kill();
  const after = connect(), cold = await box.launch();
  const retry = after.writer(request, cold);
  assert.equal(await retry.recover(), 'blocked');
  await assert.rejects(retry.dispatch(), /stale/);
  assert.equal(after.expire(Number.MAX_SAFE_INTEGER), 0);
  assert.equal(db.reserve(request).phase, 'blocked');
  assert.equal(db.published(request), undefined);
  assert.throws(() => after.writer(request, cold), /terminal/);
  assert.equal(cold.observations.filter(item => item.kind === 'request').length, 0);
  assert.ok((await prompts(cold)).length <= 1);
  await cold.stop();
});
