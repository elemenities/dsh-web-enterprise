import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect, guard } from './rc1-streams.mjs';

export function triggers() {
  const approval = (role = 'owner') => ({ role, title: randomUUID(), tag: randomUUID(), reason: randomUUID() });
  return {
    replay: approval(), shared: approval(), personal: approval('reader'), delegate: approval(), reject: approval(),
    question: { role: 'owner', title: randomUUID(), tag: randomUUID(), callId: randomUUID() },
  };
}

const denied = 'remote-access/denied';
const malformed = 'gateway/bad-request';
const allow = { kind: 'result', value: 'allowed-once' };
const next = { kind: 'next' };
const reject = message => ({ kind: 'rejected', error: { name: 'AcceptanceError', message } });
const tuple = ({ clientId, eventId }, outcome) => ({ clientId, eventId, outcome });
const readable = (role, probe) => probe.role === 'reader' ? role === 'reader' : role !== 'outsider';

export async function events(api, users, state, markers) {
  const { replay, shared, personal, delegate, reject: rejection, question } = markers.triggers;
  const target = { owner: markers.group.id, reader: markers.reader.id };
  const observer = {
    owner: markers.personal.id, reader: markers.reader.id, outsider: markers.outsider.id, admin: markers.group.id,
  };
  const tabs = new Set();
  const generations = new Set();

  async function rename(role, title) {
    const result = await api.rpc(users[role], 'session/rename', { request: { sessionId: target[role], title } });
    assert.ok(result.title === title, 'Interaction trigger title was not accepted');
  }

  async function post(role, args, code) {
    const { status, body } = await api.call(users[role], '$events/result', args);
    assert.equal(status, 200, 'Event result must use the RPC envelope');
    assert.equal(body.result.ok, !code, `${role}: unexpected event settlement`);
    if (code) {
      assert.ok(body.result.error.code === code, `${role}: wrong event refusal`);
      assert.deepEqual(Object.keys(body.result.error.details), [], 'Event refusal exposed metadata');
    }
  }

  async function open(role, pending) {
    const tab = { role, expected: pending };
    const inspect = guard(state, role);
    const forbidden = [];
    for (const probe of Object.values(markers.triggers)) {
      if (!readable(role, probe)) forbidden.push(probe.title, `${probe.tag}:host:`);
      if (role !== probe.role) {
        if (probe.callId) forbidden.push(probe.callId, 'Synthetic question');
        else forbidden.push(probe.reason);
      }
    }
    tab.mux = await connect(api, users[role], frame => {
      inspect(frame);
      const wire = JSON.stringify(frame);
      assert.ok(!forbidden.some(text => wire.includes(text)), `${role}: leaked interaction data`);
      const value = frame.value;
      if (value?.type === 'cancel') {
        assert.ok(tab.cancelId && tab.cancelId === value.eventId, `${role}: unsolicited cancellation`);
        tab.cancelId = undefined;
      } else if (value?.type === 'waterfall') {
        const probe = tab.expected;
        assert.ok(probe && role === probe.role && value.agentId === target[role]
          && typeof value.eventId === 'string' && value.eventId, `${role}: unexpected waterfall`);
        const request = value.request;
        assert.ok(request && !('agent' in request) && !('signal' in request), 'Unprojected request');
        if (probe.callId) {
          assert.ok(value.event === 'user-questions/request' && request.wait?.callId === probe.callId
            && request.wait.timed && request.questions?.[0]?.id === 'q'
            && request.questions[0].question === 'Synthetic question', 'Wrong timed question');
        } else {
          assert.ok(value.event === 'approval/request' && request.toolName === 'acceptance'
            && request.reason === probe.reason, 'Wrong approval request');
        }
        tab.eventId = value.eventId;
        tab.expected = undefined;
      }
    });
    tabs.add(tab);
    tab.stream = tab.mux.open('$events');
    const ready = await tab.stream.next();
    assert.ok(ready.type === 'ready' && typeof ready.host?.home === 'string' && typeof ready.clientId === 'string'
      && ready.clientId && !generations.has(ready.clientId), 'Missing or reused event generation');
    generations.add(ready.clientId);
    tab.clientId = ready.clientId;
    if (pending) await tab.stream.until(value => value.type === 'waterfall');
    return tab;
  }

  async function close(tab) {
    tabs.delete(tab);
    await tab.mux.close();
  }

  // Read through a later, entitled emit on every source. The socket inspector
  // sees all frames, including ones queued before a wait or after its sentinel.
  async function fence(probes, outcome) {
    const phase = outcome ? 'finish' : 'start';
    const names = probes.map(probe => Object.keys(markers.triggers).find(key => markers.triggers[key] === probe));
    api.diag(`Interactions: ${names.join(', ')} ${phase}`);
    await Promise.all([...tabs].map(async tab => {
      const { role } = tab;
      const waiting = new Set(probes.map(probe => `${probe.tag}:${phase}:${role}`));
      const [probe] = probes;
      let completed = false;
      await tab.stream.until(value => {
        if (value.type !== 'emit' || value.event !== 'api-session/error') return false;
        const [id, text] = value.args;
        if (id === observer[role]) {
          for (const active of probes) {
            assert.ok(text !== `${active.tag}:missing-provider:${role}`, 'Timed question provider unavailable in scratch overlay');
            assert.ok(outcome || text !== `${active.tag}:finish:${role}`, 'Host interaction failed before start');
          }
        }
        if (outcome && id === target[probe.role] && text.startsWith(`${probe.tag}:host:`)) {
          assert.ok(!completed && text === `${probe.tag}:host:${outcome}`, 'Unexpected Host continuation');
          completed = true;
        }
        if (id === observer[role]) waiting.delete(text);
        return waiting.size === 0;
      });
      if (outcome) assert.equal(completed, readable(role, probe), `${role}: wrong Host completion audience`);
      assert.ok(!tab.expected && !tab.cancelId, `${role}: missing interaction or cancellation`);
    }));
  }

  async function start(...probes) {
    for (const tab of tabs) tab.expected = probes.find(probe => tab.role === probe.role);
    await Promise.all(probes.map(probe => rename(probe.role, probe.title)));
    await fence(probes);
  }

  try {
    const reader = await open('reader');
    await open('admin');
    await open('outsider');
    // Nobody can answer yet. Suppressing a non-writer must leave a real
    // pending request for the next writer, including after a tab disconnects.
    await start(replay);
    const stale = await open('owner', replay);
    await close(stale);
    const owner = await open('owner', replay);
    const other = await open('owner', replay);
    assert.ok(stale.eventId === owner.eventId && owner.eventId === other.eventId, 'Replay changed event identity');
    await post('owner', tuple(stale, allow), denied);
    other.cancelId = owner.eventId;
    await post('owner', tuple(owner, allow));
    await fence([replay], 'allowed-once');
    await post('owner', tuple(owner, allow), denied);
    await post('owner', tuple(other, next), denied);

    // A new generation must see only the new request through the start fence.
    const settledId = owner.eventId;
    const fresh = await open('owner');
    await start(shared, personal);
    assert.ok(fresh.eventId === owner.eventId && fresh.eventId !== settledId, 'Stale interaction on a new generation');
    await close(fresh);

    // Both requests are live while testing mismatched Peers and capabilities.
    assert.ok(owner.eventId === other.eventId && reader.eventId !== owner.eventId, 'Bad concurrent event identities');
    for (const outcome of [allow, next, reject(shared.reason)]) {
      await post('reader', tuple(owner, outcome), denied);
      await post('reader', { ...tuple(reader, outcome), eventId: owner.eventId }, denied);
      await post('owner', { ...tuple(owner, outcome), eventId: reader.eventId }, denied);
    }
    await post('owner', { ...tuple(owner, allow), clientId: randomUUID() }, denied);
    await post('reader', { ...tuple(reader, allow), eventId: randomUUID() }, denied);
    await post('owner', { eventId: owner.eventId, outcome: allow }, malformed);
    await post('owner', { clientId: owner.clientId, outcome: allow }, malformed);
    await post('owner', { ...tuple(owner, allow), agentId: target.owner }, malformed);
    await post('owner', tuple(owner, next));
    await post('owner', tuple(owner, allow), denied);
    // Delegation cannot relinquish the *other* writable tab, nor can one
    // writer's completion cause the other user's pending request to vanish.
    await post('reader', tuple(reader, { kind: 'result', value: 'rejected' }));
    await fence([personal], 'rejected');
    await post('owner', tuple(other, allow));
    await fence([shared], 'allowed-once');
    await close(other);

    await start(delegate);
    await post('owner', tuple(owner, next));
    await fence([delegate], 'fallback');
    await start(rejection);
    await post('owner', tuple(owner, reject(rejection.reason)));
    await fence([rejection], 'exception');

    await start(question);
    const args = { agentId: target.owner, callId: question.callId };
    const answer = { answers: [{ id: 'q', selected: [], custom: 'ok' }] };
    await reader.mux.open('userQuestions/attachWait', args).denied();
    const wait = owner.mux.open('userQuestions/attachWait', args);
    const duration = await wait.next();
    assert.ok(Object.keys(duration).length === 1 && Number.isSafeInteger(duration.remainingMs)
      && duration.remainingMs > 0 && duration.remainingMs <= 30000, 'Invalid timed question claim');
    for (const payload of [{ ...args, answer }, { callId: question.callId, answer }]) {
      const { status, body } = await api.call(users.reader, 'userQuestions/answer', payload);
      assert.ok(status === 403 && body.code && !('result' in body), 'Question bypassed the write gate');
    }
    const result = { kind: 'result', value: answer };
    await post('reader', { ...tuple(reader, result), eventId: owner.eventId }, denied);
    await post('owner', tuple(owner, result));
    await fence([question], 'answered');
    await wait.ended();
    await owner.mux.open('userQuestions/attachWait', args).ended();
    await post('owner', tuple(owner, result), denied);
  } finally {
    await Promise.all([...tabs].map(close));
    for (const [role, id] of Object.entries(target)) {
      await rename(role, state.sessions.find(session => session.id === id).title);
    }
  }
}
