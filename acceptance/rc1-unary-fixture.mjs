// Read the active root once at the settled web entry boundary. Keep all
// descriptors, receivers and provider metadata inside the scratch Host.
import { symbols } from '@deepseek-ai/cordis';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';
import { browserMinimums, roleCases, unaryCases } from './rc1-unary-cases.mjs';
import { inspectBinding, registrationId, resolveUnary, validateCases } from './rc1-unary.mjs';

export const inject = ['webServer', 'connection', 'typert', 'typertGateway'];

function snapshot(ctx, expected) {
  const { local, lookups, contexts } = ctx.typert;
  const strict = local.list();
  const bindings = new Map();
  const markers = [];
  const ids = new Set(expected.keys());
  const hosts = new Map();
  function observe(namespace, method, invocation) {
    const id = registrationId(namespace, method);
    if (id) ids.add(id);
    if (invocation?.kind === 'context' && !hosts.has(invocation.context)) {
      hosts.set(invocation.context, contexts.getHost(invocation.context));
    }
  }
  const definitions = lookups.definitions();
  const providers = new Map();
  function lookup(key) {
    if (!providers.has(key)) providers.set(key, lookups.get(key));
  }
  for (const definition of definitions) lookup(definition.key);
  for (const descriptor of strict) {
    observe(descriptor.namespace, descriptor.method, descriptor.invocation);
    for (const parameter of descriptor.parameters) {
      if (parameter.source === 'lookup') lookup(parameter.lookup);
    }
  }
  for (const [service, definition] of Object.entries(ctx.reflect.props)) {
    if (definition.type !== 'service') continue;
    const receiver = ctx.get(service);
    if (receiver === null || (typeof receiver !== 'object' && typeof receiver !== 'function')) continue;
    const original = receiver[symbols.original] ?? receiver;
    const binding = inspectBinding(original, service);
    if (!binding) continue;
    bindings.set(service, binding);
    if (binding.namespace === null) continue;
    for (const marker of remoteMethods(original)) {
      markers.push({ service, namespace: binding.namespace, marker });
      observe(binding.namespace, marker.exportName ?? marker.method, marker.invocation);
    }
  }
  const { connection } = ctx;
  const hasSeen = new Set();
  const fetchRoutes = new Set();
  for (const id of ids) {
    if (local.hasSeen(id)) hasSeen.add(id);
    const path = `/api/${id}`;
    if (connection.fetchRoute(path) !== undefined) fetchRoutes.add(path);
  }
  const interceptor = connection._interceptors.get('/api');
  const events = typeof ctx.typertGateway.invoke === 'function' && typeof interceptor?.handler === 'function'
    && typeof interceptor.matches === 'function' && interceptor.matches('$events/result') === true;
  return { strict, markers, bindings, hasSeen, definitions, lookups: providers, contexts: hosts, fetchRoutes, events };
}

export function apply(ctx) {
  ctx.on('webserver/entry-url', () => {
    let difference;
    try {
      const expected = validateCases(unaryCases, roleCases, browserMinimums);
      [difference] = resolveUnary(snapshot(ctx, expected), expected);
    } catch {
      difference = { category: 'observer', id: 'invalid-operation' };
    }
    process.stdout.write(difference
      ? `rc1: unary fixture failed ${difference.category} ${difference.id}\n`
      : 'rc1: unary fixture ready\n');
  });
}
