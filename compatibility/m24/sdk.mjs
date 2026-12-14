import assert from 'node:assert/strict';

// A receipt, session.status or session/wait alone is not a completed turn.
export function completed(events, messageId, text) {
  const user = events.findIndex(e => e.type === 'user/message' && e.data.id === messageId);
  assert.ok(user >= 0, 'missing durable prompt');
  const assistant = events.findIndex((e, i) => i > user && e.type === 'assistant/message');
  const terminal = events.findIndex((e, i) => i > user && e.type === 'turn/end');
  assert.ok(assistant > user && terminal > assistant, 'missing assistant or turn/end');
  assert.equal(events[terminal].data.reason.kind, 'completed');
  assert.equal(events[terminal].data.turn, events[assistant].data.turn);
  const blocks = events[assistant].data.message.content;
  assert.equal(blocks.filter(block => block.type === 'text').map(block => block.text).join(''), `reply:${text}`);
  return events[terminal].data.turn;
}

export async function exerciseSdk(launch, sessionId) {
  const ids = new Set();
  const observed = [];
  let priorTurn = 0;
  for (const text of ['first', 'resume']) {
    const worker = await launch();
    try {
      const { serverInfo } = await worker.call('initialize', { provider: 'm24', model: 'local', cwd: '/state/work' });
      assert.equal(serverInfo.name, 'deepseek-harness-sdk-runtime');
      if (text === 'resume') await worker.call('session/resume', { sessionId });
      const { messageId } = await worker.call('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] });
      assert.ok(messageId && !ids.has(messageId));
      ids.add(messageId);
      await worker.call('session/wait', { sessionId });
      const events = worker.notifications.filter(item => item.method === 'session.event').map(({ params }) => {
        assert.equal(params.sessionId, sessionId);
        return params.event;
      });
      const turn = completed(events, messageId, text);
      assert.ok(turn > priorTurn);
      priorTurn = turn;
      assert.equal((await worker.call('session/working-directory/get', { sessionId })).cwd, '/state/work');
      for (const method of ['session/page', 'session/cancel']) {
        await assert.rejects(worker.call(method, { sessionId }), { message: `unknown DeepSeek Harness SDK runtime method: ${method}` });
      }
      await assert.rejects(worker.call('session/wait'), /sessionId string/);
      assert.ok(worker.notifications.every(item => ['session.event', 'session.status'].includes(item.method)));
      await worker.call('shutdown');
    } finally { await worker.stop(); }
    observed.push(...worker.observations.filter(item => item.kind === 'request'));
  }
  return observed;
}
