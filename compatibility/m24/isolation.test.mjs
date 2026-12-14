import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sandbox } from './sandbox.mjs';
import { completed } from './sdk.mjs';
import { openBroker } from './broker.mjs';

const marker = () => randomBytes(16).toString('hex');
async function attach(box, uid) {
  const worker = await box.launch();
  const scope = { tenant: randomUUID(), user: randomUUID(), conversation: randomUUID(), store: box.store, session: box.session };
  const broker = openBroker(worker, scope);
  const { grant } = broker;
  const call = (method, params) => broker.call(grant, method, params);
  const { children, mounts, marker: observed, isolation } = worker.audit();
  assert.ok(children >= 2, 'init and DSH process observed before teardown');
  assert.deepEqual(mounts.filter(m => m.writable).map(m => m.target), ['/state']);
  assert.ok(mounts.some(m => m.target === '/opt/runtime/probe' && !m.writable));
  assert.deepEqual(isolation, { kind: 'isolation', uid, gid: uid, network: ['lo'], docker: false,
    marker: false, cpu: '100000 100000', memory: '805306368', pids: '80' });
  return { broker, call, grant, worker, observed, text: marker(), messageId: randomUUID() };
}

async function runTurn({ call, text, messageId }) {
  assert.equal((await call('stat')).exists, false);
  assert.equal((await call('create', { preset: 'chat' })).registered, false);
  assert.deepEqual(await call('prompt', { text, messageId }), { messageId });
  await call('flush');
}

test('two tenants: same native ID, separate stores, capabilities, streams and process lifetimes', async t => {
  const session = randomUUID();
  const left = sandbox(t, { uid: 41001, session });
  const right = sandbox(t, { uid: 41002, session });
  const [a, b] = await Promise.all([attach(left, 41001), attach(right, 41002)]);
  assert.notEqual(a.observed, b.observed);
  assert.throws(() => openBroker(a.worker, b.grant), /invalid assignment/);
  await assert.rejects(a.worker.call('stat', {}, 'bad'), /refused/);
  await assert.rejects(a.worker.call('stat', {}, marker() + marker()), /refused/);
  for (const key of Object.keys(a.grant)) {
    await assert.rejects(a.broker.call({ ...a.grant, [key]: randomUUID() }, 'stat'), /denied/);
  }
  for (const method of ['stat', 'create', 'resume', 'page', 'prompt', 'cancel', 'flush']) {
    await assert.rejects(a.broker.call(undefined, method), /denied/);
    await assert.rejects(a.broker.call(b.grant, method), /denied/);
    await assert.rejects(a.broker.call({ ...a.grant, proof: b.grant.proof }, method), /denied/);
  }
  for (const method of ['launch', 'exec', 'list', 'search', 'download', 'approval', 'initialize']) {
    await assert.rejects(a.call(method), /denied/);
  }
  for (const field of ['session', 'sessionId', 'uid', 'id', 'cwd', 'path', 'image', 'mounts', 'capability']) {
    await assert.rejects(a.call('stat', { [field]: marker() }), /refused/);
  }
  await Promise.all([runTurn(a), runTurn(b)]);
  for (const [own, other] of [[a, b], [b, a]]) {
    const { events, header } = await own.call('page', { offset: 0, limit: 64 });
    assert.equal(header.id, session);
    completed(events, own.messageId, own.text);
    const stream = own.worker.notifications;
    assert.equal(stream.filter(n => n.method === 'delta').map(n => n.params.text).join(''), `reply:${own.text}`);
    for (const value of [other.text, other.messageId, other.observed, other.grant.proof, own.grant.proof]) {
      assert.ok(!JSON.stringify([stream, events]).includes(value));
    }
  }
  const started = a.worker.nextDelta();
  await a.call('prompt', { messageId: randomUUID(), text: 'cancel' });
  assert.equal((await started).text, 'reply:');
  // Admission already returned. The durability barrier, not the receipt, is pending.
  const lost = assert.rejects(a.call('flush'), /worker exited|disconnected/);
  await a.worker.kill();
  await lost;
  assert.equal(a.worker.ready, false);
  assert.deepEqual(a.worker.audit(), { live: false, children: 0 });
  await assert.rejects(a.call('stat'), /not ready/);
  assert.equal((await b.call('stat')).exists, true);
  await b.worker.stop();
  assert.deepEqual(b.worker.audit(), { live: false, children: 0 });
  const reattached = await attach(right, 41002);
  await assert.rejects(reattached.broker.call(b.grant, 'stat'), /denied/);
  assert.equal((await reattached.call('stat')).exists, true);
  await reattached.worker.stop();
  const audit = a.broker.audit();
  assert.deepEqual(audit.at(-1), { operation: 'flush', outcome: 'failed' });
  assert.ok(audit.some(e => e.operation === 'page' && e.outcome === 'denied'));
  for (const value of [a.grant.proof, a.text, b.text, session]) assert.ok(!JSON.stringify(audit).includes(value));
});
