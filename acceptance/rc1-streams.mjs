import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseRemoteStreamServerMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol';
import WebSocket from 'ws';

// Inspect the whole envelope, including refusals and cancellation frames. Never include
// a frame, path, credential or canary in the test runner's failure diagnostics.
export function guard(state, role, removed = false) {
  const forbidden = [];
  for (const [owner, id] of Object.entries(state.personalIds)) {
    if (owner !== role) forbidden.push(id, state.personalPaths[owner]);
  }
  const shared = role !== 'outsider' && !removed;
  if (!shared) forbidden.push(state.groupId, state.groupName, state.groupWorkspaceId, state.groupPath,
    state.workspaceTitle, state.removedTitle);
  for (const session of state.sessions) {
    if (session.scopeId === 'personal' ? session.role !== role : !shared) {
      forbidden.push(session.id, session.title, session.text, session.image?.ref.attachmentId);
    }
  }
  const markers = forbidden.filter(Boolean);
  return frame => {
    const wire = JSON.stringify(frame);
    assert.ok(!markers.some(marker => wire.includes(marker)), `${role}: foreign data in mux frame`);
  };
}

// Register all listeners before opening any logical stream. A later sentinel on one
// source cannot consume an earlier delivery queued on a different logical stream.
export async function connect(api, user, inspect = () => {}, query = '') {
  const ws = api.socket(user, api.origin, query);
  const queues = new Map();
  const waiters = new Set();
  let failure, code, expectedClose;
  const wake = () => { for (const resolve of waiters) resolve(); };
  const fail = error => { failure ??= error; wake(); };
  ws.on('error', () => fail(new Error('Mux transport error')));
  ws.on('close', status => { code = status; wake(); });
  ws.on('message', (data, binary) => {
    let frame;
    try {
      if (binary) throw new Error();
      frame = parseRemoteStreamServerMessage(data.toString());
    } catch {
      return fail(new Error('Malformed mux downlink'));
    }
    try {
      inspect(frame);
      const queue = queues.get(frame.streamId);
      assert.ok(queue && !queue.terminal, 'Unsolicited mux frame');
      if (frame.type !== 'item') queue.terminal = true;
      queue.frames.push(frame);
      wake();
    } catch (error) { fail(error); }
  });
  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(8000) });
  } catch {
    ws.terminate();
    throw new Error('Mux open failed');
  }

  async function wait(ready, signal, label) {
    while (!ready()) {
      if (failure) throw failure;
      assert.equal(code, undefined, `Mux closed waiting for ${label}`);
      assert.ok(!signal.aborted, `Timed out waiting for ${label}`);
      const { promise, resolve } = Promise.withResolvers();
      waiters.add(resolve);
      signal.addEventListener('abort', resolve, { once: true });
      await promise;
      signal.removeEventListener('abort', resolve);
      waiters.delete(resolve);
    }
    if (failure) throw failure;
  }
  function send(message) {
    if (failure) throw failure;
    assert.equal(ws.readyState, WebSocket.OPEN, 'Mux no longer live');
    ws.send(typeof message === 'string' || Buffer.isBuffer(message) ? message : JSON.stringify(message));
  }
  function open(endpoint, args = {}) {
    const streamId = String(queues.size + 1);
    const queue = { frames: [], terminal: false };
    queues.set(streamId, queue);
    const request = { type: 'open', streamId, endpoint, payload: { args } };
    send(request);
    async function frame(signal = AbortSignal.timeout(8000)) {
      await wait(() => queue.frames.length, signal, endpoint);
      return queue.frames.shift();
    }
    async function next(signal) {
      const message = await frame(signal);
      assert.ok(message.type === 'item', `${endpoint}: expected an item`);
      return message.value;
    }
    return {
      next,
      async until(predicate) {
        const signal = AbortSignal.timeout(8000);
        for (;;) {
          const value = await next(signal);
          if (predicate(value)) return value;
        }
      },
      async denied() {
        const message = await frame();
        assert.ok(message.type === 'error' && message.error.code === 'remote-access/denied'
          && message.error.message === 'Stream access denied.' && message.error.details.reason === 'no-allow',
        `${endpoint}: expected a logical refusal before any data`);
      },
      async ended() { assert.ok((await frame()).type === 'end', `${endpoint}: expected end`); },
      cancel: () => send({ type: 'cancel', streamId }),
      end: () => send({ type: 'end', streamId }),
      item: value => send({ type: 'item', streamId, value }),
      duplicate: () => send(request),
    };
  }
  async function closed(expected) {
    expectedClose = expected;
    await wait(() => code !== undefined, AbortSignal.timeout(8000), 'mux closure');
    assert.equal(code, expected);
  }
  async function close() {
    try {
      if (expectedClose === undefined) {
        assert.equal(ws.readyState, WebSocket.OPEN, 'Unexpected mux disconnect');
        ws.close(1000);
        await closed(1000);
      }
      if (failure) throw failure;
      for (const { frames } of queues.values()) {
        assert.ok(!frames.some(frame => frame.type === 'error'), 'Unexpected logical stream error');
      }
    } finally {
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
    }
  }
  return { open, send, closed, close };
}

export async function protocol(api, user, inspect, sessionId) {
  for (const reject of [
    mux => mux.send('{'),
    mux => mux.send(Buffer.from(JSON.stringify({ type: 'end', streamId: '1' }))),
    async mux => {
      const stream = mux.open('$events');
      assert.equal((await stream.next()).type, 'ready');
      stream.duplicate();
    },
  ]) {
    const mux = await connect(api, user, inspect);
    try {
      await reject(mux);
      await mux.closed(1008);
    } finally { await mux.close(); }
  }
  const mux = await connect(api, user, inspect, '?acceptance=1');
  try {
    const live = mux.open('workspace/follow');
    const uplink = mux.open('session/control');
    const sibling = mux.open('sessionStatus/follow');
    live.end();
    assert.equal((await live.next()).type, 'baseline');
    assert.equal((await uplink.next()).type, 'baseline');
    assert.equal((await sibling.next()).type, 'baseline');
    uplink.item({});
    await uplink.denied();
    uplink.end();
    uplink.item(null);
    uplink.cancel();
    for (const endpoint of [
      'terminal/watch', 'terminal/retain', 'terminal/attach', 'workspaceFiles/changes',
      'session/observeEvent', 'unknown/stream',
    ]) {
      await mux.open(endpoint).denied();
    }
    for (const endpoint of ['sessionReferenceResolver/candidates', 'fileReferences/list']) {
      await mux.open(endpoint, { agentId: sessionId, query: '' }).denied();
    }
    live.cancel();
    await api.rpc(user, 'sessionStatus/mark', { sessionId, action: { type: 'unread' } });
    const change = await sibling.next();
    assert.ok(change.type === 'changed' && change.state.sessionId === sessionId && change.state.manualUnread,
      'Existing sibling did not survive a refusal');
  } finally { await mux.close(); }
}
