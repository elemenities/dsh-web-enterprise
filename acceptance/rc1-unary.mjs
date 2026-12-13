// Acceptance-only comparisons. No Host imports, profile access or business calls.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const settlement = '$events/result';
const invalid = 'invalid-operation';
const blockers = new Set(['resource-binding', 'target-contract', 'deployment-authority', 'insufficient-evidence']);
const categories = new Set([
  'unclassified', 'missing-binding', 'binding-drift', 'mode-drift', 'wire-drift', 'invalid-binding',
  'ambiguous', 'provider-mismatch', 'route-conflict', 'empty-snapshot', 'observer',
]);
const reservedFetch = new Set(['/api/session/uploadFileBinary', '/api/session.markdown', '/api/session.export']);
const text = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const segment = value => typeof value === 'string' && value !== '.' && value !== '..' && /^[A-Za-z0-9_$.-]{1,80}$/u.test(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function registrationId(namespace, method) {
  if (segment(namespace) && segment(method)) return `${namespace}/${method}`;
}

function validId(id) {
  if (typeof id !== 'string') return false;
  const slash = id.indexOf('/');
  return slash > 0 && segment(id.slice(0, slash)) && segment(id.slice(slash + 1));
}

function safeId(id, expected) {
  if (!validId(id)) return invalid;
  if (expected.has(id)) return id;
  return `op-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`;
}

function requireValid(condition) {
  if (!condition) throw new Error('invalid-register');
}

function validWires(parameters, receiver) {
  if (!Array.isArray(parameters)) return false;
  const wires = new Set();
  if (receiver !== 'direct') {
    if (!record(receiver) || !segment(receiver.context) || !segment(receiver.wire)) return false;
    wires.add(receiver.wire);
  }
  for (const tuple of parameters) {
    if (!Array.isArray(tuple) || tuple.length !== 3) return false;
    const [wire, source, lookup] = tuple;
    if (!segment(wire) || wires.has(wire)) return false;
    if (source === 'lookup' ? !segment(lookup) : source !== 'json' || lookup !== null) return false;
    wires.add(wire);
  }
  return true;
}

function validateRow(row) {
  requireValid(record(row) && validId(row.id) && text(row.consumer) && text(row.authority) && text(row.decision));
  const { state, origin, service, implementation, receiver, parameters, evidence, blocker } = row;
  requireValid(blocker === null || blockers.has(blocker));
  requireValid(record(evidence) && text(evidence.reference) && (evidence.kind === 'packed'
    || evidence.kind === 'focused' || (evidence.kind === 'source' && text(evidence.reason))));
  requireValid((state === 'special') === (row.id === settlement));
  if (state === 'absent' || state === 'withdrawn' || state === 'special') {
    requireValid(origin === (state === 'special' ? 'special' : null) && service === null
      && implementation === null && receiver === null && parameters === null);
    return;
  }
  requireValid(segment(service) && segment(implementation) && validWires(parameters, receiver));
  requireValid(origin === 'strict' || origin === 'src');
  if (state === 'unbound') requireValid(origin === 'strict');
  else requireValid(state === (receiver === 'direct' ? 'bound' : 'context'));
}

// The packed call sites have fixed identities. A removed observation, swapped
// principal or inverted expected result must not redefine the test itself.
const observations = new Map([
  ['1-admin', ['authAdmin/users', 'admin', 'users']],
  ['1-reader', ['authAdmin/users', 'reader', 'permission-denied']],
  ['3-before', ['commands/list', 'reader', 'directory']],
  ['3-removed', ['commands/list', 'reader', 'unreadable']],
  ['3-restored', ['commands/list', 'reader', 'directory']],
  ['5-owner', ['commands/list', 'owner', 'directory']],
  ['5-reader', ['commands/list', 'reader', 'directory']],
  ['5-admin', ['commands/list', 'admin', 'directory']],
  ['5-outsider', ['commands/list', 'outsider', 'unreadable']],
]);
const scenarios = ['admin', 'outsider', 'owner', 'reader', 'new member'];

export function validateCases(unaryCases, roleCases, browserMinimums) {
  requireValid(Array.isArray(unaryCases) && Array.isArray(roleCases) && record(browserMinimums));
  const index = new Map();
  for (const row of unaryCases) {
    validateRow(row);
    requireValid(!index.has(row.id));
    index.set(row.id, row);
  }
  requireValid(index.get(settlement)?.state === 'special');
  requireValid(index.get('fileUploads/upload')?.state === 'bound');
  const agent = ['agentId', 'lookup', 'agent'];
  for (const [id, origin, implementation, parameters] of [
    ['authAdmin/users', 'src', 'users', []],
    ['commands/list', 'strict', 'list', [agent]],
    ['fileReferences/list', 'strict', 'remoteList', [agent, ['query', 'json', null]]],
  ]) {
    const row = index.get(id);
    requireValid(row?.state === 'bound' && row.origin === origin && row.service === id.split('/')[0]
      && row.implementation === implementation && isDeepStrictEqual(row.parameters, parameters));
  }
  const required = new Map(observations);
  for (const item of roleCases) {
    requireValid(record(item) && required.has(item.key));
    const [id, role, outcome] = required.get(item.key);
    const row = index.get(id);
    requireValid(item.id === id && item.role === role && item.expected === outcome
      && row?.state === 'bound' && row.evidence.kind === 'packed');
    required.delete(item.key);
  }
  requireValid(required.size === 0 && Object.keys(browserMinimums).length === scenarios.length);
  for (const role of scenarios) {
    const ids = browserMinimums[role];
    requireValid(Object.hasOwn(browserMinimums, role) && Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length);
    for (const id of ids) {
      const row = index.get(id);
      requireValid(row?.state === 'bound' && row.evidence.kind === 'packed');
    }
  }
  return index;
}

// Stop at the first declaration, including an accessor shadowing a data
// property. Neither a binding nor a method getter is safe to execute.
function property(object, name) {
  for (let target = object; target !== null; target = Object.getPrototypeOf(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    if (descriptor !== undefined) return descriptor;
  }
}

export function inspectBinding(original, service) {
  const descriptor = property(original, 'typertRemote');
  if (descriptor === undefined) return;
  const binding = descriptor.value;
  if (binding !== null && (typeof binding === 'object' || typeof binding === 'function')) {
    const namespace = property(binding, 'namespace')?.value;
    if (segment(namespace) && property(binding, 'service')?.value === original
      && property(binding, 'serviceKey')?.value === service) return { original, namespace };
  }
  return { original, namespace: null };
}

// SRC reads the prototype implementation's spelling. Only identifier lists
// are supported; never evaluate or expose the method source.
function srcParameters(method, definitions) {
  const source = Function.prototype.toString.call(method);
  const open = source.indexOf('(');
  const close = source.indexOf(')', open + 1);
  if (open < 0 || close < 0) return;
  const body = source.slice(open + 1, close).trim();
  if (!body) return [];
  const names = body.split(',').map(part => part.trim());
  if (names.at(-1) === 'signal') names.pop();
  if (new Set(names).size !== names.length) return;
  const parameters = [];
  for (const name of names) {
    if (name === 'signal' || !/^[$A-Z_a-z][$\w]*$/u.test(name)) return;
    const lookup = definitions.get(name);
    if (lookup === null) return; // More than one definition has this parameter.
    parameters.push(lookup === undefined ? [name, 'json', null] : [lookup.wire, 'lookup', lookup.key]);
  }
  return parameters;
}

function matchesProvider(provider, wire, codec) {
  return provider !== undefined && provider.wire === wire && (codec?.mode !== 'strict'
    || (text(codec.typeSymbol) && provider.wireTypeSymbol === codec.typeSymbol));
}

function compareBinding(snapshot, definitions, candidate, strict, row) {
  const { service, namespace } = candidate;
  const subject = strict ? candidate : candidate.marker;
  const implementation = strict ? subject.implementation ?? subject.method : subject.method;
  const binding = snapshot.bindings.get(service);
  if (!segment(service) || !segment(implementation) || (binding && binding.namespace !== namespace)) return 'invalid-binding';
  if (!binding && row.state !== 'unbound') return 'missing-binding';
  if (binding && typeof property(binding.original, implementation)?.value !== 'function') return 'invalid-binding';
  // SRC reads the signature from the prototype, even when the callable
  // on the active receiver is an instance-bound version of that method.
  const prototypeMethod = !strict && property(Object.getPrototypeOf(binding.original), implementation)?.value;
  if (!strict && typeof prototypeMethod !== 'function') return 'invalid-binding';
  const invocation = subject.invocation;
  let receiver = 'direct';
  if (invocation?.kind === 'context') {
    const provider = snapshot.contexts.get(invocation.context);
    const wire = strict ? invocation.wire : provider?.wire;
    if (!matchesProvider(provider, wire, invocation.codec)) return 'provider-mismatch';
    receiver = { context: invocation.context, wire };
  } else if (invocation?.kind !== 'direct') return 'invalid-binding';
  const state = !binding ? 'unbound' : receiver === 'direct' ? 'bound' : 'context';
  if (row.state !== state || row.origin !== (strict ? 'strict' : 'src') || row.service !== service
    || row.implementation !== implementation || !isDeepStrictEqual(row.receiver, receiver)) return 'binding-drift';

  const parameters = strict
    ? subject.parameters.map(p => [p.wire, p.source, p.lookup ?? null])
    : srcParameters(prototypeMethod, definitions);
  if (!validWires(parameters, receiver)) return 'wire-drift';
  for (const [index, [wire, source, lookup]] of parameters.entries()) {
    if (source === 'lookup' && !matchesProvider(snapshot.lookups.get(lookup), wire,
      strict ? subject.parameters[index].codec : undefined)) return 'provider-mismatch';
  }
  if (!isDeepStrictEqual(parameters, row.parameters)) return 'wire-drift';
}

function compareEndpoint(snapshot, definitions, id, { strict, markers }, row) {
  if (strict.length > 1) return 'ambiguous';
  const withdrawn = !strict.length && snapshot.hasSeen.has(id);
  if (!strict.length && !withdrawn && markers.length > 1) return 'ambiguous';
  const candidate = strict[0] ?? (withdrawn ? undefined : markers[0]);
  const path = `/api/${id}`;
  if (id === settlement) {
    if (strict.length || markers.length || snapshot.fetchRoutes.has(path)) return 'route-conflict';
    if (!snapshot.events) return 'missing-binding';
    return;
  }
  if (!candidate) {
    if (row && snapshot.fetchRoutes.has(path)) return 'route-conflict';
    if (!row || row.state === (withdrawn ? 'withdrawn' : 'absent')) return;
    return row.state === 'absent' || row.state === 'withdrawn' ? 'binding-drift' : 'missing-binding';
  }
  const mode = strict.length ? candidate.mode : candidate.marker.mode;
  if (mode === 'stream' && !row) return;
  if (mode !== undefined) return 'mode-drift';
  if (reservedFetch.has(path) || snapshot.fetchRoutes.has(path)) return 'route-conflict';
  if (!row) return 'unclassified';
  if (row.state === 'absent' || row.state === 'withdrawn') return 'binding-drift';
  return compareBinding(snapshot, definitions, candidate, strict.length !== 0, row);
}

// Keep every candidate until gateway precedence has been applied. In
// particular, the presence of an SRC claim says nothing about withdrawal.
export function resolveUnary(snapshot, expected) {
  const differences = [];
  function report(category, id) {
    differences.push({ category, id: safeId(id, expected) });
  }
  const definitions = new Map();
  for (const item of snapshot.definitions) {
    definitions.set(item.parameter, definitions.has(item.parameter) ? null : item);
  }
  const candidates = new Map();
  function group(id) {
    if (!candidates.has(id)) candidates.set(id, { strict: [], markers: [] });
    return candidates.get(id);
  }
  const invalidServices = new Set();
  for (const [service, binding] of snapshot.bindings) {
    if (binding.namespace === null) invalidServices.add(service);
  }
  for (const descriptor of snapshot.strict) {
    const id = registrationId(descriptor.namespace, descriptor.method);
    if (!id) report('invalid-binding');
    else group(id).strict.push(descriptor);
    // A unary descriptor reports its own binding failure by endpoint. A
    // stream-only descriptor cannot vouch for an unreadable service binding.
    if (descriptor.mode === undefined) invalidServices.delete(descriptor.service);
  }
  for (const entry of snapshot.markers) {
    const id = registrationId(entry.namespace, entry.marker.exportName ?? entry.marker.method);
    if (!id) report('invalid-binding');
    else group(id).markers.push(entry);
  }
  if (invalidServices.size) report('invalid-binding');
  if (!candidates.size && !differences.length) return [{ category: 'empty-snapshot', id: invalid }];
  for (const id of expected.keys()) group(id);
  for (const [id, claims] of candidates) {
    const category = compareEndpoint(snapshot, definitions, id, claims, expected.get(id));
    if (category) report(category, id);
  }
  return differences.sort((a, b) => compare(a.id, b.id) || compare(a.category, b.category));
}

export function unarySignal(line, stdout, waiting, casesById) {
  if (!/rc1:\s*unary/iu.test(line)) return;
  if (stdout && waiting) {
    if (line === 'rc1: unary fixture ready') return true;
    const match = /^rc1: unary fixture failed ([a-z-]+) (\S+)$/u.exec(line);
    if (match && categories.has(match[1])) {
      const [, category, id] = match;
      if (id === invalid || /^op-[0-9a-f]{16}$/u.test(id) || (validId(id) && casesById.has(id))) {
        throw new Error(`unary fixture failed ${category} ${id}`);
      }
    }
  }
  throw new Error('unexpected unary fixture signal');
}

// client.call has already checked response type and the request correlation ID.
export function usersOutcome({ status, body }, memberId, username) {
  const result = body?.result;
  if (status !== 200 || !record(result)) return 'unexpected';
  if (result.ok === true && !Object.hasOwn(result, 'error') && text(memberId) && text(username)
    && Array.isArray(result.value) && result.value.some(user => user?.userId === memberId && user.username === username
      && user.disabled === false && Array.isArray(user.roles) && user.roles.length === 1 && user.roles[0] === 'member')) return 'users';
  const error = result.error;
  if (result.ok === false && !Object.hasOwn(result, 'value') && error?.code === 'gateway/internal'
    && error.message === '[forbidden] This action requires the "users.manage" permission.'
    && record(error.details) && !Object.keys(error.details).length) return 'permission-denied';
  return 'unexpected';
}

export function commandsOutcome({ status, body }) {
  if (status === 403 && body?.code === 'session-not-readable' && !Object.hasOwn(body, 'result')) return 'unreadable';
  const result = body?.result;
  if (status !== 200 || result?.ok !== true || Object.hasOwn(result, 'error')
    || !Array.isArray(result.value) || !result.value.length) return 'unexpected';
  let previous = '';
  for (const command of result.value) {
    const name = command?.name;
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]*$/u.test(name) || name <= previous || !text(command.description)) return 'unexpected';
    previous = name;
  }
  return 'directory';
}

export function createRoleEvidence(roleCases) {
  const byKey = new Map(roleCases.map(item => [item.key, item]));
  const observed = new Set();
  return {
    record(key, outcome) {
      const item = byKey.get(key);
      if (!item) throw new Error('unexpected-evidence');
      if (observed.has(key)) throw new Error(`duplicate-evidence ${item.id} ${item.role}`);
      if (outcome !== item.expected) throw new Error(`decision-mismatch ${item.id} ${item.role}`);
      observed.add(key);
    },
    finish() {
      for (const { key, id, role } of roleCases) {
        if (!observed.has(key)) throw new Error(`missing-evidence ${id} ${role}`);
      }
    },
  };
}

export function auditPost(pathname, casesById) {
  if (pathname === '/api/auth/login' || pathname === '/api/auth/logout' || pathname === '/api/session/uploadFileBinary') return true;
  if (!pathname.startsWith('/api/')) return false;
  const id = pathname.slice(5);
  const row = casesById.get(id);
  if (id === settlement) return row?.state === 'special';
  return row?.state === 'bound';
}

// The same successful exchange is required for explicit UI assertions and
// scenario minimums. Void successes have no value field on the JSON wire.
export async function rpcValue(response, origin, method) {
  const url = `${origin}/api/${method}`;
  const request = response?.request();
  const headers = response?.headers();
  if (!request || request.url() !== url || request.method() !== 'POST' || request.redirectedFrom()
    || response.url() !== url || response.status() !== 200
    || headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json'
    || Object.hasOwn(headers, 'location') || await response.finished()) throw new Error('invalid-browser-response');
  const sent = request.postDataJSON();
  const body = await response.json();
  if (!record(sent) || sent.type !== 'client-request' || sent.method !== method || !text(sent.rpcId)
    || !record(body) || body.type !== 'server-response' || body.rpcId !== sent.rpcId
    || !record(body.result) || body.result.ok !== true || Object.hasOwn(body.result, 'error')) {
    throw new Error('invalid-browser-response');
  }
  return body.result.value;
}

// One observer per role, bound to its primary page. Retire a generation as
// soon as navigation starts; only a committed shell can enroll new requests.
export function createBrowserEvidence(origin, frame, required) {
  const missing = new Set(required);
  const pending = new Set();
  let generation;
  return {
    navigated(current) {
      if (current === frame && !generation && current.url() === `${origin}/`) generation = Symbol();
    },
    start(request) {
      if (request.frame() !== frame) return;
      if (request.isNavigationRequest()) {
        generation = undefined;
        return;
      }
      if (!generation || !missing.size || request.method() !== 'POST') return;
      const url = request.url();
      const prefix = `${origin}/api/`;
      if (!url.startsWith(prefix)) return;
      const method = url.slice(prefix.length);
      if (!missing.has(method)) return;
      const enrolled = generation;
      const check = request.response().then(async response => {
        if (enrolled !== generation || !response || response.request() !== request) return;
        await rpcValue(response, origin, method);
        if (enrolled === generation) missing.delete(method);
      }).catch(() => {
        // Aborts and denials never count. A later success may still qualify.
      }).finally(() => pending.delete(check));
      pending.add(check);
    },
    async settle() {
      while (pending.size) await Promise.all(pending);
    },
    finish() {
      for (const id of missing) throw new Error(`missing-browser-operation ${id}`);
    },
  };
}

export function releaseVerdict(unaryCases) {
  const holds = unaryCases.filter(row => row.blocker !== null).sort((a, b) => compare(a.id, b.id));
  if (!holds.length) return { code: 0, lines: ['No recorded unary policy blockers'] };
  return { code: 2, lines: holds.map(({ blocker, id }) => `HOLD ${blocker} ${id}`) };
}
