// Only Cordis contexts and their isolation maps inherit metadata. Reject
// accessors and inherited registration fields without reading their values.
const absent = Symbol();

function field(record, key, inherit = false) {
  if (record === null || typeof record !== 'object') throw new TypeError();
  for (let target = record; target; target = Object.getPrototypeOf(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor) {
      if (!Object.hasOwn(descriptor, 'value')) throw new TypeError();
      return descriptor.value;
    }
    if (!inherit) {
      if (key in record) throw new TypeError();
      break;
    }
  }
  return absent;
}

function compareRoute(route, kind, path, row) {
  if (!row) return 'extra-route';
  const named = kind === 'exact' || kind === 'prefix';
  if (Array.isArray(route) || field(route, 'kind') !== (named ? kind : absent)
    || field(route, 'path') !== path) return 'registry-shape';

  const handler = field(route, 'handler');
  const resource = field(route, 'resource');
  let responder;
  if (typeof handler === 'function' && resource === absent) responder = 'handler';
  else if (typeof resource === 'function' && handler === absent) responder = 'resource';
  else return 'registry-shape';

  // Missing or undefined defaults to required at dispatch, but isn't an
  // explicit declaration. A selector is observed, never called.
  let auth = field(route, 'auth');
  if (typeof auth === 'function') auth = 'dynamic';
  else if (auth !== absent && auth !== undefined && auth !== 'required'
    && auth !== 'anonymous' && auth !== 'deny') return 'registry-shape';
  if (auth !== row.auth || responder !== row.responder) return 'route-drift';
}

const tables = [['exact', 'exact'], ['prefixes', 'prefix'], ['upgrades', 'upgrade']];
const listeners = ['webserver/request', 'webserver/authorize', 'webserver/upgrade'];

function scope(ctx, isolate) {
  const label = field(field(ctx, isolate, true), 'webServer', true);
  if (label === absent || typeof label !== 'symbol') throw new TypeError();
  return label;
}

// Cordis 4.2 dispatch itself can emit internal/dispatch. Count only the idle
// hooks that its global flag or Service filter would select for this server.
function matchListeners(server, events, isolate) {
  const hooks = field(events, '_hooks');
  if (typeof isolate !== 'symbol' || Object.getPrototypeOf(hooks) !== null) return false;
  const label = scope(field(server, 'ctx'), isolate);
  for (const name of listeners) {
    const bucket = field(hooks, name);
    let count = 0;
    if (bucket !== absent) {
      if (!Array.isArray(bucket)) return false;
      const length = field(bucket, 'length');
      for (let i = 0; i < length; i++) {
        const hook = field(bucket, i);
        const ctx = field(hook, 'ctx');
        const global = field(hook, 'global');
        const removed = field(hook, 'removed');
        if (!ctx || typeof ctx !== 'object' || typeof field(hook, 'callback') !== 'function'
          || (global !== absent && typeof global !== 'boolean') || (removed !== absent && removed !== false)) return false;
        // A global pre-admission middleware cannot stand in for the scoped static header hook.
        if (name === 'webserver/request' && global === true) return false;
        if (global === true || scope(ctx, isolate) === label) count++;
      }
    }
    if (count !== 1) return false;
  }
  return true;
}

export function compareDirect(server, events, isolate, expected) {
  try {
    let matched = 0;
    for (const [name, kind] of tables) {
      const table = field(server, name);
      for (const [path, route] of Map.prototype.entries.call(table)) {
        if (typeof path !== 'string') return 'registry-shape';
        const difference = compareRoute(route, kind, path, expected.get(`${kind}:${path}`));
        if (difference) return difference;
        matched++;
      }
    }
    const fallback = field(server, 'fallback');
    if (fallback === absent || fallback === undefined) return 'missing-route';
    const difference = compareRoute(fallback, 'fallback', absent, expected.get('fallback:'));
    if (difference) return difference;
    // Native Map entries are unique within each kind, and every observed
    // key matched above. Any remaining expected key is therefore missing.
    if (matched + 1 !== expected.size) return 'missing-route';
  } catch {
    return 'registry-shape';
  }
  try {
    if (!matchListeners(server, events, isolate)) return 'listener-drift';
  } catch {
    return 'listener-drift';
  }
}

export function directSignal(line, stdout, waiting) {
  if (!/rc1:\s*direct/iu.test(line)) return;
  if (stdout && waiting) {
    if (line === 'rc1: direct fixture ready') return true;
    const failure = /^rc1: direct fixture failed (registry-shape|extra-route|route-drift|missing-route|listener-drift|provider-drift|observer)$/u.exec(line);
    if (failure) throw new Error(`direct fixture failed ${failure[1]}`);
  }
  throw new Error('unexpected direct fixture signal');
}
