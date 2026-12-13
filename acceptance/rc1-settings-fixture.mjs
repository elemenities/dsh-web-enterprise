// Scratch overlay only. Observe the packaged registrations without replacing any of them.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { symbols } from '@deepseek-ai/cordis';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';
import z from '@deepseek-ai/schemastery';
import { pluginMethods } from './rc1-plugin-cases.mjs';

const pluginPrefixes = Object.keys(pluginMethods).map(namespace => `${namespace}/`);

export const Config = z.object({
  label: z.string().volatile(),
  token: z.string().role('secret').volatile(),
});
export const inject = ['auth', 'webServer', 'connection', 'typert', 'typertGateway',
  'sessionController', 'configEditor',
  'settingsController', 'credentialsController', 'modelController', 'sessionReferenceResolver', 'fileReferences',
  ...Object.keys(pluginMethods)];

function checkRegistrations(ctx) {
  // saveSelection looks up the optional editor through its Cordis use site.
  // Check that exact native caller, with the normal profile editor present.
  const controller = ctx.sessionController[symbols.original] ?? ctx.sessionController;
  const defaults = controller.commands.ctx.agentDefaultModel;
  assert.equal(typeof ctx.configEditor.edit, 'function');
  assert.equal(typeof defaults.saveSelection, 'function');
  assert.equal(defaults.ctx.get('configEditor'), undefined);
  const interceptor = ctx.connection._interceptors.get('/api');
  const { local } = ctx.typert;
  assert.equal(typeof ctx.typertGateway.invoke, 'function');
  assert.equal(interceptor.matches('settings/m9Unknown'), false);
  for (const [service, namespace, methods, implementation] of [
    ['settingsController', 'settings', ['describe', 'update', 'replace', 'mutate', 'openSettingsDocument']],
    ['credentialsController', 'credentials', ['describe', 'set', 'unset']],
    ['modelController', 'models', ['catalog', 'initializeDefaultModel']],
    ['sessionReferenceResolver', 'sessionReferenceResolver', ['candidates'], 'remoteExportCandidates'],
    ['fileReferences', 'fileReferences', ['list'], 'remoteList'],
    ...Object.entries(pluginMethods).map(([namespace, methods]) => [namespace, namespace, methods]),
  ]) {
    assert.equal(interceptor.matches(`${namespace}/m10Unknown`), false);
    const receiver = ctx.get(service);
    const original = receiver[symbols.original] ?? receiver;
    const binding = original.typertRemote;
    assert.ok(binding.service === original && binding.serviceKey === service && binding.namespace === namespace);
    for (const method of methods) {
      const endpoint = `${namespace}/${method}`;
      const descriptor = local.get(endpoint);
      if (descriptor !== undefined) {
        assert.ok(descriptor.service === service && descriptor.namespace === namespace && descriptor.method === method);
        assert.equal(typeof original[descriptor.implementation ?? method], 'function');
        if (implementation) {
          assert.ok(descriptor.mode === undefined && descriptor.implementation === implementation);
          assert.ok(isDeepStrictEqual(descriptor.parameters.map(p => [p.wire, p.source, p.lookup]), [
            ['agentId', 'lookup', 'agent'], ['query', 'json', undefined],
          ]));
        }
      } else {
        assert.ok(!local.hasSeen(endpoint));
        const marker = remoteMethods(original).find(row => (row.exportName ?? row.method) === method);
        assert.ok(marker && typeof original[marker.method] === 'function');
        if (implementation) assert.ok(marker.method === implementation);
      }
      assert.equal(interceptor.matches(endpoint), true);
    }
  }
}

function isNotice(args) {
  const revision = args?.expectedRevision;
  return Number.isSafeInteger(revision) && revision >= 0 && isDeepStrictEqual(args, {
    ns: 'ui-settings-general', expectedRevision: revision,
    ops: [{ op: 'set', path: ['welcomeNoticeVersion'], value: '2026-09-28.1' }],
  });
}

export function apply(ctx) {
  const seen = new Set();
  function record(name) {
    if (seen.has(name)) return;
    writeFileSync(join(process.env.ROOT, name), '', { mode: 0o600, flag: 'wx' });
    seen.add(name);
  }
  function observer(endpoint, args) {
    if (endpoint.startsWith('sessionReferenceResolver/') || endpoint.startsWith('fileReferences/')) {
      record('m11-policy-seen');
      return { code: 'fixture-refused', message: 'Unexpected reference access.' };
    }
    if (pluginPrefixes.some(prefix => endpoint.startsWith(prefix))) {
      record('m10-policy-seen');
      return { code: 'fixture-refused', message: 'Unexpected plugin access.' };
    }
    if (endpoint === 'settings/describe') return record('m9-read-seen');
    if (endpoint === 'credentials/describe' || endpoint === 'models/catalog') return;
    if (endpoint === 'settings/mutate' && isNotice(args)) return;
    if (!/^(settings|credentials|models)\//.test(endpoint)) return;
    record('m9-write-seen');
    return { code: 'fixture-refused', message: 'Unexpected configuration write.' };
  }
  ctx.effect(() => ctx.auth.registerPolicy(observer));
  ctx.on('webserver/entry-url', () => {
    try {
      checkRegistrations(ctx);
      process.stdout.write('rc1: settings fixture ready\n');
    } catch {
      process.stdout.write('rc1: settings fixture failed\n');
    }
  });
}
