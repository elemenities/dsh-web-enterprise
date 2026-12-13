import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  auditPost, commandsOutcome, createBrowserEvidence, createRoleEvidence, inspectBinding, releaseVerdict,
  resolveUnary, rpcValue, unarySignal, usersOutcome, validateCases,
} from '../acceptance/rc1-unary.mjs';

// Synthetic observations and independent expectations. No runtime or production register.
const direct = { kind: 'direct' };
const agent = ['agentId', 'lookup', 'agent'];
const query = ['query', 'json', null];
const declaration = { key: 'agent', parameter: 'agent', wire: 'agentId', wireTypeSymbol: 'AgentId' };
const agentParameter = {
  name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent', codec: { mode: 'strict', typeSymbol: 'AgentId' },
};
const list = {
  namespace: 'commands', method: 'list', service: 'commands', invocation: direct,
  parameters: [agentParameter], scope: { context: 'agent', wire: 'agentId' }, result: { mode: 'strict' },
};
const marker = { service: 'commands', namespace: 'commands', marker: { method: 'list', invocation: direct } };

class Directory {
  list(agent, signal) { this.called = true; }
  remoteList(agent, query, signal) { this.called = true; }
}
class Commands extends Directory {
  called = false;
  newVerb() { this.called = true; }
}

function bind(original, service = 'commands', namespace = service) {
  original.typertRemote = { service: original, serviceKey: service, namespace };
  return inspectBinding(original, service);
}

function snapshot(overrides = {}) {
  return {
    strict: [list], markers: [marker], bindings: new Map([['commands', bind(new Commands())]]),
    definitions: [declaration], lookups: new Map([['agent', declaration]]), contexts: new Map(),
    hasSeen: new Set(), fetchRoutes: new Set(), events: true, ...overrides,
  };
}

function row(id, changes = {}) {
  const [service, implementation] = id.split('/');
  return {
    id, service, implementation, origin: 'strict', state: 'bound', receiver: 'direct', parameters: [],
    consumer: 'directory menu', authority: 'reader', decision: 'check named reader',
    evidence: { kind: 'packed', reference: 'directory contrast' }, blocker: null, ...changes,
  };
}
const command = row('commands/list', { parameters: [agent] });
const outside = (id, state) => row(id, {
  state, origin: state === 'special' ? 'special' : null, service: null, implementation: null, receiver: null, parameters: null,
});
const events = outside('$events/result', 'special');
const expected = (...rows) => new Map(rows.map(item => [item.id, item]));
const diff = (category, id = 'commands/list') => ({ category, id });
const hashed = id => `op-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`;

function rejects(action, message) {
  try {
    action();
  } catch (error) {
    assert.ok(error.message === message, 'unexpected diagnostic');
    return;
  }
  assert.fail('required failure missing');
}

test('strict aliases and inherited methods win over SRC; Client scope does not change the receiver', () => {
  const active = snapshot();
  const files = new Commands();
  active.bindings.set('fileReferences', bind(files, 'fileReferences'));
  active.strict.push({
    namespace: 'fileReferences', method: 'list', service: 'fileReferences', implementation: 'remoteList',
    invocation: direct, parameters: [agentParameter, { name: 'query', wire: 'query', source: 'json' }],
  });
  const alias = { service: 'fileReferences', namespace: 'fileReferences',
    marker: { method: 'remoteList', exportName: 'list', invocation: direct } };
  active.markers.push(alias, alias);
  const reference = row('fileReferences/list', { implementation: 'remoteList', parameters: [agent, query] });
  const reviewed = expected(command, reference);
  assert.deepEqual(resolveUnary(active, reviewed), []);
  active.strict[1].implementation = 'list';
  assert.deepEqual(resolveUnary(active, reviewed), [diff('binding-drift', reference.id)]);
  active.strict.pop();
  active.markers.pop();
  assert.deepEqual(resolveUnary(active, reviewed), [diff('binding-drift', reference.id)]);
  assert.deepEqual(resolveUnary(active, expected(command, { ...reference, origin: 'src' })), []);
  assert.equal(files.called, false);
});

test('an SRC export rename loses the old public verb and introduces an unreviewed one', () => {
  const subject = snapshot({ strict: [], markers: [
    { ...marker, marker: { ...marker.marker, exportName: 'newVerb' } },
  ] });
  const reviewed = expected({ ...command, origin: 'src' });
  assert.deepEqual(resolveUnary(subject, reviewed), [
    diff('missing-binding'), diff('unclassified', hashed('commands/newVerb')),
  ]);
  assert.equal(subject.bindings.get('commands').original.called, false);
});

test('withdrawal, missing service and ambiguity are distinct from SRC fallback', () => {
  const reviewed = expected(command);
  const active = snapshot({ strict: [], hasSeen: new Set([command.id]) });
  assert.deepEqual(resolveUnary(active, reviewed), [diff('missing-binding')]);
  assert.deepEqual(resolveUnary(active, expected(outside(command.id, 'withdrawn'))), []);
  assert.deepEqual(resolveUnary(active, expected(outside(command.id, 'absent'))), [diff('binding-drift')]);
  active.hasSeen.clear();
  active.markers.push(marker);
  assert.deepEqual(resolveUnary(active, reviewed), [diff('ambiguous')]);
  active.strict.push(list, list);
  assert.deepEqual(resolveUnary(active, reviewed), [diff('ambiguous')]);
  active.strict.pop();
  active.bindings.clear();
  assert.deepEqual(resolveUnary(active, reviewed), [diff('missing-binding')]);
  assert.deepEqual(resolveUnary(active, expected({ ...command, state: 'unbound' })), []);
  assert.deepEqual(resolveUnary(snapshot(), expected(outside(command.id, 'absent'))), [diff('binding-drift')]);
  const absent = outside('catalog/unused', 'absent');
  assert.deepEqual(resolveUnary(snapshot(), expected(command, absent)), []);
  assert.deepEqual(resolveUnary(snapshot(), expected(command, row(absent.id))), [diff('missing-binding', absent.id)]);
});

test('strict wire order, lookup availability, identity and codec type are checked independently', () => {
  const json = { name: 'query', source: 'json', wire: 'query' };
  const active = snapshot({ strict: [{ ...list, parameters: [json, agentParameter] }] });
  const reviewed = expected({ ...command, parameters: [agent, query] });
  assert.deepEqual(resolveUnary(active, reviewed), [diff('wire-drift')]);
  active.strict[0].parameters = [agentParameter, json];
  active.lookups.clear();
  assert.deepEqual(resolveUnary(active, reviewed), [diff('provider-mismatch')]);
  for (const change of [{ wire: 'sessionId' }, { wireTypeSymbol: 'SessionId' }]) {
    active.lookups.set('agent', { ...declaration, ...change });
    assert.deepEqual(resolveUnary(active, reviewed), [diff('provider-mismatch')]);
  }
  active.lookups.set('agent', declaration);
  active.strict[0].parameters = [{ wire: 'agentId', name: 'agentId', source: 'json' }, json];
  assert.deepEqual(resolveUnary(active, reviewed), [diff('wire-drift')]);
});

test('SRC follows identifier-only prototype signatures, definitions and final cancellation', () => {
  const src = expected({ ...command, origin: 'src' });
  const active = snapshot({ strict: [] });
  assert.deepEqual(resolveUnary(active, src), []);
  const receiver = active.bindings.get('commands').original;
  receiver.list = receiver.list.bind(receiver);
  assert.deepEqual(resolveUnary(active, src), []);
  assert.equal(receiver.called, false);
  active.definitions.push({ ...declaration, key: 'other' });
  assert.deepEqual(resolveUnary(active, src), [diff('wire-drift')]);
  active.definitions.pop();
  active.lookups.clear();
  assert.deepEqual(resolveUnary(active, src), [diff('provider-mismatch')]);
  for (const Service of [
    class { list(signal, agent) {} }, class { list(agent, agentId) {} }, class { list({ agent }) {} },
    class { list(agent = 'private-sentinel') {} }, class { list(...args) {} },
  ]) {
    const observation = snapshot({ strict: [], bindings: new Map([['commands', bind(new Service())]]) });
    assert.ok(isDeepStrictEqual(resolveUnary(observation, src), [diff('wire-drift')]));
  }
  const service = new class { list(sessionId) {} }();
  active.bindings.set('commands', bind(service));
  active.definitions.push({ key: 'session', parameter: 'session', wire: 'sessionId' });
  assert.deepEqual(resolveUnary(active, expected({ ...command, origin: 'src', parameters: [['sessionId', 'json', null]] })), []);
  active.bindings.set('commands', bind({ list() {} }));
  assert.deepEqual(resolveUnary(active, src), [diff('invalid-binding')]);
});

test('Context identity comes from invocation and the matching Host provider, never from scope', () => {
  const receiver = { context: 'room', wire: 'roomId' };
  const invocation = { kind: 'context', ...receiver, codec: { mode: 'strict', typeSymbol: 'RoomId' } };
  const active = snapshot({ strict: [{ ...list, scope: undefined, invocation }] });
  const context = { ...command, state: 'context', receiver };
  assert.deepEqual(resolveUnary(active, expected(context)), [diff('provider-mismatch')]);
  active.contexts.set('room', { wire: 'roomId', wireTypeSymbol: 'OtherId' });
  assert.deepEqual(resolveUnary(active, expected(context)), [diff('provider-mismatch')]);
  active.contexts.set('room', { wire: 'roomId', wireTypeSymbol: 'RoomId' });
  assert.deepEqual(resolveUnary(active, expected(command)), [diff('binding-drift')]);
  assert.deepEqual(resolveUnary(active, expected(context)), []);
  active.strict = [];
  active.markers = [{ ...marker, marker: { method: 'list', invocation: { kind: 'context', context: 'room' } } }];
  assert.deepEqual(resolveUnary(active, expected({ ...context, origin: 'src' })), []);
});

test('binding and method accessors are never evaluated, including overrides', () => {
  let reads = 0;
  function poison() { reads++; throw new Error('private-sentinel'); }
  const services = [Object.defineProperty(new Commands(), 'typertRemote', { get: poison })];
  for (const key of ['namespace', 'serviceKey', 'service']) {
    const original = new Commands();
    bind(original);
    Object.defineProperty(original.typertRemote, key, { get: poison });
    services.push(original);
  }
  const shadow = new Commands();
  bind(shadow);
  services.push(Object.defineProperty(shadow, 'list', { get: poison }));
  const mismatched = new Commands();
  bind(mismatched);
  mismatched.typertRemote.service = new Commands();
  services.push(mismatched);
  for (const service of services) {
    const active = snapshot({ bindings: new Map([['commands', inspectBinding(service, 'commands')]]) });
    assert.deepEqual(resolveUnary(active, expected(command)), [diff('invalid-binding')]);
  }
  const onlyStream = snapshot({ strict: [list, { ...list, namespace: 'tail', service: 'tail', mode: 'stream' }] });
  onlyStream.bindings.set('tail', inspectBinding(services[0], 'tail'));
  assert.deepEqual(resolveUnary(onlyStream, expected(command)), [diff('invalid-binding', 'invalid-operation')]);
  assert.equal(reads, 0);
});

test('streams stay out of the unary set but crossing the boundary in either direction fails', () => {
  const stream = { ...list, method: 'follow', mode: 'stream' };
  const active = snapshot({ strict: [list, stream] });
  assert.deepEqual(resolveUnary(active, expected(command)), []);
  active.strict[1] = { ...stream, mode: undefined };
  assert.deepEqual(resolveUnary(active, expected(command)), [diff('unclassified', hashed('commands/follow'))]);
  for (const mode of ['stream', 'unsupported']) {
    assert.deepEqual(resolveUnary(snapshot({ strict: [{ ...list, mode }] }), expected(command)), [diff('mode-drift')]);
  }
  const src = snapshot({ strict: [], markers: [{ ...marker, marker: { ...marker.marker, mode: 'stream' } }] });
  assert.deepEqual(resolveUnary(src, expected(command)), [diff('mode-drift')]);
  assert.deepEqual(resolveUnary(snapshot({ strict: [], markers: [] }), expected(command, events)), [diff('empty-snapshot', 'invalid-operation')]);
});

test('exact Fetch claims conflict with unary dispatch; event settlement needs its special claim alone', () => {
  const reviewed = expected(command, events);
  assert.deepEqual(resolveUnary(snapshot(), reviewed), []);
  assert.deepEqual(resolveUnary(snapshot({ events: false }), reviewed), [diff('missing-binding', events.id)]);
  assert.deepEqual(resolveUnary(snapshot({ fetchRoutes: new Set(['/api/commands/list']) }), reviewed), [diff('route-conflict')]);
  const reservation = outside('session/openWorkspacePath', 'absent');
  const collision = snapshot({ fetchRoutes: new Set([`/api/${reservation.id}`]) });
  assert.deepEqual(resolveUnary(collision, expected(command, reservation)), [diff('route-conflict', reservation.id)]);
  const active = snapshot({ strict: [list, { ...list, namespace: '$events', method: 'result' }] });
  assert.deepEqual(resolveUnary(active, reviewed), [diff('route-conflict', events.id)]);
  active.strict[1] = { ...list, namespace: 'session', method: 'uploadFileBinary' };
  assert.deepEqual(resolveUnary(active, reviewed), [diff('route-conflict', hashed('session/uploadFileBinary'))]);
});

test('a held operation cannot hide a new verb, an unbound descriptor or malformed identifiers', () => {
  const held = { ...command, blocker: 'target-contract' };
  const reviewed = expected(held);
  const active = snapshot();
  assert.deepEqual(resolveUnary(active, reviewed), []);
  active.strict.push({ ...list, method: 'newVerb' });
  const unknown = diff('unclassified', hashed('commands/newVerb'));
  assert.deepEqual(resolveUnary(active, reviewed), [unknown]);
  active.strict[1] = { ...list, method: 'newVerb', service: 'absent' };
  assert.deepEqual(resolveUnary(active, reviewed), [unknown]);
  for (const method of ['private-sentinel/extra', 'private-sentinel\n', '.', '..', '', 'a'.repeat(81), null]) {
    active.strict[1] = { ...list, method };
    assert.ok(isDeepStrictEqual(resolveUnary(active, reviewed), [diff('invalid-binding', 'invalid-operation')]));
  }
  active.strict[1] = { ...list, method: 'private-sentinel' };
  active.fetchRoutes.add('/api/commands/list');
  assert.ok(isDeepStrictEqual(resolveUnary(active, reviewed), [diff('route-conflict'), diff('unclassified', hashed('commands/private-sentinel'))]));
  assert.equal(active.bindings.get('commands').original.called, false);
});

test('only one expected stdout readiness signal counts; child failures have a closed vocabulary', () => {
  const parse = (line, stdout = true, waiting = true) => unarySignal(line, stdout, waiting, expected(command));
  const ready = 'rc1: unary fixture ready';
  const failed = 'rc1: unary fixture failed ';
  const bad = 'unexpected unary fixture signal';
  assert.equal(parse('rc1: image seeds ready'), undefined);
  assert.equal(parse('dsh web: http://127.0.0.1:1234/login'), undefined);
  assert.equal(parse(ready), true);
  rejects(() => parse(ready, false), bad);
  rejects(() => parse(ready, true, false), bad);
  for (const reason of ['observer invalid-operation', 'missing-binding commands/list', `unclassified ${hashed('commands/newVerb')}`]) {
    rejects(() => parse(failed + reason), `unary fixture failed ${reason}`);
  }
  for (const line of [ready + ' private-sentinel', 'prefix ' + ready, failed + 'observer private-sentinel/value',
    failed + 'bad-category commands/list', failed + 'observer op-private-sentinel', failed + 'observer commands/list\nprivate-sentinel']) {
    rejects(() => parse(line), bad);
  }
});

test('browser classification is exact and includes direct, Fetch and settlement exceptions', () => {
  const cases = expected(command, events, outside('catalog/unused', 'absent'), { ...row('old/verb'), state: 'unbound' });
  for (const path of ['auth/login', 'auth/logout', 'session/uploadFileBinary', '$events/result', command.id]) {
    assert.equal(auditPost(`/api/${path}`, cases), true);
  }
  for (const path of ['auth/session', 'auth/login/extra', 'remote.mux', 'session/uploadFileBinary/extra', 'catalog/unused',
    'old/verb', 'commands/private-sentinel', 'commands/list?private-sentinel', 'commands/list/extra']) {
    assert.equal(auditPost(`/api/${path}`, cases), false);
  }
});

const origin = 'http://localhost:3100';
const shell = () => ({ url: () => `${origin}/` });
const missing = `missing-browser-operation ${command.id}`;

function exchange(frame, options = {}) {
  const url = `${origin}/api/${command.id}`;
  const request = {
    frame: () => frame,
    isNavigationRequest: () => false,
    url: () => url,
    method: () => 'POST',
    redirectedFrom: () => null,
    postDataJSON: () => ({ type: 'client-request', method: command.id, rpcId: 'one', ...options.sent }),
    response: async () => response,
    ...options.request,
  };
  const response = {
    request: () => request,
    url: () => url,
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json; charset=utf-8' }),
    finished: async () => null,
    json: async () => ({ type: 'server-response', rpcId: 'one', result: { ok: true }, ...options.received }),
    ...options.response,
  };
  return { request, response };
}

test('attempted but unsuccessful calls never satisfy a browser minimum, including valid-looking failures', async () => {
  const frame = shell();
  const audit = createBrowserEvidence(origin, frame, [command.id]);
  audit.navigated(frame);
  for (const options of [
    { request: { method: () => 'GET' } },
    { request: { url: () => `${origin}/api/${command.id}?alias` } },
    { request: { url: () => `https://elsewhere.invalid/api/${command.id}` } },
    { request: { redirectedFrom: () => ({}) } },
    { response: { url: () => `${origin}/api/other/list` } },
    { response: { headers: () => ({ 'content-type': 'text/plain' }) } },
    { response: { headers: () => ({ 'content-type': 'application/json', location: '/' }) } },
    { response: { status: () => 403 } },
    { response: { finished: async () => new Error('aborted') } },
    { response: { json: async () => JSON.parse('[') } },
    { sent: { type: 'server-response' } },
    { sent: { method: 'other/list' } },
    { sent: { rpcId: ' ' }, received: { rpcId: ' ' } },
    { received: { rpcId: 'two' } },
    { received: { type: 'client-request' } },
    { received: { result: { ok: false } } },
    { received: { result: { ok: 'true' } } },
    { received: { result: { ok: true, error: {} } } },
  ]) {
    const { request, response } = exchange(frame, options);
    audit.start(request);
    await assert.rejects(rpcValue(response, origin, command.id));
  }
  for (const response of [async () => null, async () => { throw new Error('network'); },
    async () => exchange(frame).response]) {
    audit.start(exchange(frame, { request: { response } }).request);
  }
  await audit.settle();
  rejects(audit.finish, missing);
  const later = exchange(frame);
  audit.start(later.request);
  await audit.settle();
  assert.equal(await rpcValue(later.response, origin, command.id), undefined);
  audit.finish();
});

test('request-start enrollment excludes other tabs, roles and responses crossing a document boundary', async () => {
  const primary = shell();
  const peer = shell();
  const owner = createBrowserEvidence(origin, primary, [command.id]);
  const reader = createBrowserEvidence(origin, peer, [command.id]);
  owner.start(exchange(primary).request);
  owner.navigated(primary);
  reader.navigated(peer);
  owner.start(exchange(peer).request);
  reader.start(exchange(primary).request);
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();
  const stale = exchange(primary, { response: { json() {
    reading.resolve();
    return body.promise;
  } } });
  owner.start(stale.request);
  await reading.promise;
  owner.start({ frame: () => primary, isNavigationRequest: () => true });
  owner.start(exchange(primary).request);
  owner.navigated(primary);
  body.resolve({ type: 'server-response', rpcId: 'one', result: { ok: true } });
  await owner.settle();
  rejects(owner.finish, missing);
  const current = exchange(primary, { received: { result: { ok: true, value: 0 } } });
  owner.start(current.request);
  await owner.settle();
  assert.equal(await rpcValue(current.response, origin, command.id), 0);
  owner.finish();
  await reader.settle();
  rejects(reader.finish, missing);
});

const roles = [
  { key: '1-admin', id: 'authAdmin/users', role: 'admin', expected: 'users' },
  { key: '1-reader', id: 'authAdmin/users', role: 'reader', expected: 'permission-denied' },
  { key: '3-before', id: command.id, role: 'reader', expected: 'directory' },
  { key: '3-removed', id: command.id, role: 'reader', expected: 'unreadable' },
  { key: '3-restored', id: command.id, role: 'reader', expected: 'directory' },
  { key: '5-owner', id: command.id, role: 'owner', expected: 'directory' },
  { key: '5-reader', id: command.id, role: 'reader', expected: 'directory' },
  { key: '5-admin', id: command.id, role: 'admin', expected: 'directory' },
  { key: '5-outsider', id: command.id, role: 'outsider', expected: 'unreadable' },
];
const success = value => ({ status: 200, body: { result: { ok: true, value } } });
const failure = error => ({ status: 200, body: { result: { ok: false, error } } });
const directory = success([{ name: 'a-1', description: 'First' }, { name: 'b', description: 'Second' }]);
const denied = { status: 403, body: { code: 'session-not-readable' } };

test('membership evidence requires an observed directory, explicit denial, then a directory again', () => {
  const timeline = roles.filter(item => item.key.startsWith('3-'));
  const complete = createRoleEvidence(timeline);
  const missing = createRoleEvidence(timeline);
  complete.record('3-before', commandsOutcome(directory));
  missing.record('3-before', commandsOutcome(directory));
  complete.record('3-removed', commandsOutcome(denied));
  complete.record('3-restored', commandsOutcome(directory));
  missing.record('3-restored', commandsOutcome(directory));
  complete.finish();
  rejects(() => complete.record('3-restored', 'directory'), 'duplicate-evidence commands/list reader');
  rejects(() => complete.record('private-sentinel', 'unreadable'), 'unexpected-evidence');
  rejects(() => missing.record('3-removed', commandsOutcome({ status: 403, body: { code: 'other' } })), 'decision-mismatch commands/list reader');
  rejects(() => missing.finish(), 'missing-evidence commands/list reader');
  rejects(() => createRoleEvidence(roles).record('5-outsider', commandsOutcome(directory)), 'decision-mismatch commands/list outsider');
});

test('a refusal needs its policy code and a directory needs well-formed, increasing entries', () => {
  const [a, b] = directory.body.result.value;
  for (const value of [undefined, null, [], [null], [a, a], [b, a], [a, { ...b, description: ' ' }],
    [{ ...a, name: 'Bad' }], [{ ...a, name: 123 }], [{ request: { agentId: 'nested' } }], { value: [a] }]) {
    assert.equal(commandsOutcome(success(value)), 'unexpected');
  }
  for (const response of [{ status: 403, body: { ...denied.body, result: null } }, { status: 200, body: denied.body },
    { status: 401, body: denied.body }, { status: 200, body: { result: { ...directory.body.result, error: {} } } },
    failure({ code: 'session-not-readable' }), { status: 200, body: { request: directory.body } }]) {
    assert.equal(commandsOutcome(response), 'unexpected');
  }
});

test('admin and reader outcomes depend on the named user projection and the exact provider refusal', () => {
  const classify = response => usersOutcome(response, 'u', 'reader');
  const member = { userId: 'u', username: 'reader', disabled: false, roles: ['member'] };
  const denied = { code: 'gateway/internal', message: '[forbidden] This action requires the "users.manage" permission.', details: {} };
  assert.equal(classify(success([{}, member])), 'users');
  assert.equal(classify(failure(denied)), 'permission-denied');
  for (const change of [{ userId: 'other' }, { username: 'other' }, { roles: ['member', 'admin'] }, { disabled: true }]) {
    assert.equal(classify(success([{ ...member, ...change }])), 'unexpected');
  }
  for (const change of [{ code: 'other' }, { message: 'private-sentinel' }, { details: [] }, { details: { extra: true } }]) {
    assert.equal(classify(failure({ ...denied, ...change })), 'unexpected');
  }
  const contradictory = failure(denied);
  contradictory.body.result.value = null;
  assert.equal(classify(contradictory), 'unexpected');
  rejects(() => createRoleEvidence(roles).record('1-reader', classify(failure({ code: 'gateway/internal' }))),
    'decision-mismatch authAdmin/users reader');
});

const users = row('authAdmin/users', { origin: 'src' });
const clear = [command, users, events, row('fileReferences/list', { implementation: 'remoteList', parameters: [agent, query] }),
  row('fileUploads/upload', { parameters: [agent, ['request', 'json', null]] })];
const minimums = { admin: [users.id], owner: [command.id], reader: [command.id], outsider: [command.id], 'new member': [command.id] };

test('invalid or dangling reviews, evidence and scenario keys fail closed without exposing text', () => {
  const invalid = (rows = clear, cases = roles, browser = minimums) => rejects(() => validateCases(rows, cases, browser), 'invalid-register');
  invalid([]);
  invalid([...clear, command]);
  for (const item of clear) invalid(clear.filter(row => row !== item));
  for (const changes of [
    { id: 'private-sentinel/nested/id' }, { decision: ' ' }, { blocker: 'private-sentinel' }, { origin: 'other' },
    { state: 'context' }, { state: 'unbound', origin: 'src' }, { parameters: [agent, agent] },
    { parameters: [['agentId', 'json', 'agent']] }, { evidence: { kind: 'source', reference: 'directory:1' } },
    { evidence: { kind: 'packed', reference: '' } }, { evidence: { kind: 'other', reference: 'directory' } },
    { evidence: { kind: 'focused', reference: ' ' } }, { blocker: null, evidence: null },
  ]) invalid([...clear, row('catalog/read', changes)]);
  invalid([...clear, { ...outside('catalog/read', 'withdrawn'), service: 'catalog' }]);
  invalid([{ ...command, parameters: [['agentId', 'json', null]] }, ...clear.slice(1)]);
  invalid([{ ...command, evidence: { kind: 'focused', reference: 'reader policy' } }, ...clear.slice(1)]);
  invalid(clear, roles.slice(1));
  invalid(clear, [...roles, roles[0]]);
  for (const changes of [{ id: 'unknown/verb' }, { key: '5-admin' }, { role: 'owner' }, { expected: 'directory' }]) {
    invalid(clear, [{ ...roles[0], ...changes }, ...roles.slice(1)]);
  }
  for (const changes of [{ admin: [] }, { admin: [events.id] }, { reader: ['unknown/verb'] },
    { owner: [command.id, command.id] }, { other: [command.id] }]) invalid(clear, roles, { ...minimums, ...changes });
});

test('a valid release verdict reports holds by reviewed ID, separately from matching registration', () => {
  const index = validateCases(clear, roles, minimums);
  assert.equal(index.get(command.id), command);
  assert.deepEqual(releaseVerdict(clear), { code: 0, lines: ['No recorded unary policy blockers'] });
  const held = [{ ...command, blocker: 'target-contract' }, { ...users, blocker: 'insufficient-evidence' }, ...clear.slice(2)];
  const reviewed = validateCases(held, roles, minimums);
  assert.deepEqual(resolveUnary(snapshot(), expected(reviewed.get(command.id))), []);
  assert.deepEqual(releaseVerdict(held), { code: 2, lines: [
    'HOLD insufficient-evidence authAdmin/users', 'HOLD target-contract commands/list',
  ] });
});
