import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { exerciseSdk, completed } from './sdk.mjs';
import { sandbox } from './sandbox.mjs';

const expected = { cwd: '/state/work', preset: 'chat', provider: 'm24', model: 'local', registered: false };
function checkRoute(t, requests) {
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(row => row.users), [1, 2], 'restored conversation is not a new history');
  for (const request of requests) {
    assert.equal(request.provider, expected.provider);
    assert.equal(request.model, expected.model);
    assert.equal(request.preset, expected.preset);
    assert.equal(request.registered, false);
    assert.deepEqual(request.tools, requests[0].tools);
    assert.ok(request.tools.every(name => ['web_search', 'web_fetch'].includes(name)));
  }
  t.diagnostic(`chat / m24:local; unregistered; tools: ${JSON.stringify(requests[0].tools)}`);
}

test('sdk-preset: identified final records, resume, no page or cancel method', async t => {
  const { launch, session } = sandbox(t, { sdk: true });
  checkRoute(t, await exerciseSdk(launch, session));
});

test('Cordis: Chat before launch, live deltas, cold pages, resume and actual cancellation', async t => {
  const { launch, session, detachRegistry } = sandbox(t);
  const requests = [], turns = [];
  for (const text of ['first', 'resume']) {
    if (text === 'resume') {
      const restore = detachRegistry();
      try { await assert.rejects(launch(), /registry unavailable/); }
      finally { restore(); }
    }
    const worker = await launch();
    const { call, notifications } = worker;
    if (text === 'first') {
      await assert.rejects(call('create', { preset: 'standard' }), /refused/);
      await assert.rejects(call('create', { preset: 'chat', cwd: '/tmp' }), /refused/);
      await assert.rejects(call('stat', { sessionId: randomUUID() }), /refused/);
      await assert.rejects(call('resume'), /refused/);
      assert.equal((await call('stat')).exists, false);
    } else {
      await assert.rejects(call('page', { offset: 0, limit: 65 }), /refused/);
      const history = [];
      for (;;) {
        const { events, header } = await call('page', { offset: history.length, limit: 3 });
        assert.equal(header.id, session);
        assert.ok(events.length <= 3);
        history.push(...events);
        if (events.length < 3) break;
      }
      assert.ok(history.length > 3);
      assert.deepEqual(history.filter(e => e.type === 'permission/preset').map(e => e.data.preset), ['read-only']);
      assert.equal(new Set(history.map(event => event.seq)).size, history.length);
      completed(history, turns[0], 'first');
    }
    const live = text === 'first' ? await call('create', { preset: 'chat' }) : await call('resume');
    assert.deepEqual(live, { sessionId: session, ...expected });
    for (const method of ['terminal/execute', 'workspaceFiles/read', 'workspaceFiles/write', 'agentPresets/select']) {
      await assert.rejects(call(method), /refused/);
    }
    const messageId = randomUUID();
    turns.push(messageId);
    assert.deepEqual(await call('prompt', { messageId, text }), { messageId });
    await call('flush');
    const events = notifications.filter(n => n.method === 'session.event').map(n => n.params.event);
    completed(events, messageId, text);
    const delta = notifications.findIndex(n => n.method === 'delta');
    assert.ok(delta >= 0 && delta < notifications.findIndex(n => n.params.event?.type === 'assistant/message'));
    assert.equal(notifications.filter(n => n.method === 'delta').map(n => n.params.text).join(''), `reply:${text}`);
    if (text === 'resume') {
      const started = worker.nextDelta();
      await call('prompt', { messageId: randomUUID(), text: 'cancel' });
      await started;
      await call('cancel');
      await call('flush');
      const terminal = notifications.findLast(n => n.params.event?.type === 'turn/end');
      assert.deepEqual(terminal.params.event.data.reason, { kind: 'aborted', reason: { kind: 'user' } });
    }
    await worker.stop();
    requests.push(worker.observations.find(item => item.kind === 'request'));
  }
  checkRoute(t, requests);
});
