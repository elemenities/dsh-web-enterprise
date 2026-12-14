import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pluginMethods } from './rc1-plugin-cases.mjs';

const binary = '/api/session/uploadFileBinary';
const encoded = 'fileUploads/upload';
const markdown = '/api/session.markdown';
const archive = '/api/session.export';
const methods = ['GET', 'HEAD'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const objectPath = (dir, hash) => join(process.env.DSH_HOME, 'attachments', 'v1', dir, hash.slice(0, 2), hash);

function request(api, user, method, path, body, origin = api.origin) {
  return fetch(api.origin + path, {
    method, body, redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { origin, ...(user && { cookie: user.cookie }), ...(body && { 'content-type': 'application/octet-stream' }) },
  });
}

function checkResponse({ status, headers }, expected, admission = false) {
  assert.equal(status, expected, 'protected HTTP status');
  assert.equal(headers.get('cache-control'), admission ? 'no-store' : 'private, no-store');
  assert.ok(!headers.has('location'), 'unexpected redirect');
  if (expected === 200) return;
  for (const name of ['content-disposition', 'content-location', 'content-range', 'etag', 'last-modified', 'link']) {
    assert.ok(!headers.has(name), `protected metadata on refusal: ${name}`);
  }
  const type = headers.get('content-type')?.split(';')[0];
  assert.ok(!type || type === (admission ? 'text/plain' : 'application/json'), 'native MIME on refusal');
}

function checkDenial(body, code) {
  const message = code === 'not-session-owner' ? 'Only the Session creator may modify this Session.' : 'Request refused.';
  assert.ok(body?.code === code && body.message === message && Object.keys(body).length === 2,
    'expected an opaque refusal without a result, target or receipt');
}

// WebServer admission runs before the enterprise JSON carrier and replies in plain text.
export async function refused(response, method, admission) {
  checkResponse(response, admission?.status ?? 403, !!admission);
  if (method === 'HEAD') {
    assert.equal((await response.bytes()).length, 0);
  } else if (admission) {
    const messages = { 401: 'unauthorized', 403: 'forbidden', 503: 'authentication unavailable' };
    assert.ok(await response.text() === messages[admission.status], 'unexpected admission body');
  } else {
    checkDenial(await response.json().catch(() => assert.fail('invalid refusal JSON')), 'forbidden');
  }
}

function receipt(result) {
  assert.ok(result.ok === true && typeof result.value?.receiptId === 'string' && result.value.receiptId.length,
    'expected a staged upload receipt');
  return result.value;
}

async function fileAttempt(allowed, send) {
  const bytes = randomBytes(32);
  const hash = sha256(bytes);
  const object = objectPath('file-objects', hash);
  const result = await send(bytes);
  if (!allowed) {
    await assert.rejects(stat(object), { code: 'ENOENT' });
    return;
  }
  const { file } = receipt(result);
  assert.ok(file.attachmentId === `sha256:${hash}` && file.bytes === bytes.length, 'wrong uploaded file');
  assert.equal((await stat(object)).size, bytes.length);
}

function rawEncoded(api, user, args, { origin, method = encoded, query = '' } = {}) {
  return api.request(`/api/${encoded}${query}`, user, {
    type: 'client-request', rpcId: randomUUID(), method, payload: { args },
  }, origin ? { origin } : {});
}

async function uploads(api, user, sessionId, allowed, admission) {
  const name = 'sample.bin';
  await fileAttempt(allowed, async bytes => {
    const path = `${binary}?${new URLSearchParams({ sessionId, name })}`;
    const response = await request(api, user, 'POST', path, bytes, admission?.origin);
    if (!allowed) return refused(response, 'POST', admission);
    checkResponse(response, 200);
    return response.json();
  });
  await fileAttempt(allowed, async bytes => {
    const args = { agentId: sessionId, request: { data: bytes.toString('base64'), name } };
    if (admission) return refused(await rawEncoded(api, user, args, admission), 'POST', admission);
    const response = await api.call(user, encoded, args);
    checkResponse(response, allowed ? 200 : 403);
    if (!allowed) return checkDenial(response.body, 'not-session-owner');
    return response.body.result;
  });
}

async function imageUpload(api, user, sessionId) {
  // A clean single-frame 8-bit RGB PNG passes through rc.1 normalization unchanged.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC', 'base64');
  const query = new URLSearchParams({ sessionId, name: 'shot.png', mediaType: 'image/png' });
  const response = await request(api, user, 'POST', `${binary}?${query}`, png);
  checkResponse(response, 200);
  const { image } = receipt(await response.json());
  assert.equal(image.mediaType, 'image/png');
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  assert.ok(/^sha256:[a-f0-9]{64}$/.test(image.attachmentId));
  const normalized = await readFile(objectPath('objects', image.attachmentId.slice(7)));
  assert.equal(image.bytes, normalized.length);
  assert.ok(normalized.equals(png) && image.attachmentId === `sha256:${sha256(normalized)}`, 'wrong normalized image');
  return image;
}

function* exportRequests(sessionId) {
  const query = new URLSearchParams({ sessionId });
  for (const method of methods) {
    yield { method, path: `${markdown}?${query}`, zip: false };
    yield { method, path: `${archive}?${query}`, zip: true };
    yield { method, path: `${archive}?${query}&includeDescendants=false`, zip: true };
  }
}

async function rootLog(api, response, session) {
  const path = join(api.root, `${randomUUID()}.zip`);
  await writeFile(path, await response.bytes(), { mode: 0o600 });
  function unzip(option, ...args) {
    const { status, stdout } = spawnSync('unzip', [option, path, ...args], { timeout: 10000 });
    assert.equal(status, 0, `archive extraction failed: ${option}`);
    return stdout;
  }
  unzip('-t');
  const entries = unzip('-Z1').toString('utf8').replace(/\n$/, '').split('\n');
  const log = 'session.v4.jsonl';
  const media = session.image && `media/${session.image.ref.attachmentId}.png`;
  const expected = media ? [log, media] : [log];
  assert.ok(entries.length === expected.length && expected.every(name => entries.includes(name)),
    'archive must contain exactly the root log and its journaled media');
  if (media) {
    assert.ok(unzip('-p', media).equals(Buffer.from(session.image.data, 'base64')), 'wrong archived image bytes');
  }
  return unzip('-p', log).toString('utf8');
}

export async function readExports(api, user, state, session) {
  for (const { method, path, zip } of exportRequests(session.id)) {
    const response = await request(api, user, method, path);
    checkResponse(response, 200);
    assert.equal(response.headers.get('content-type')?.split(';')[0], zip ? 'application/zip' : 'text/markdown');
    if (zip) assert.match(response.headers.get('content-disposition'), /^attachment; filename="dsh-session-[\w-]+\.zip"$/);
    if (method === 'HEAD') {
      assert.equal((await response.bytes()).length, 0);
      continue;
    }
    const content = zip ? await rootLog(api, response, session) : await response.text();
    assert.ok(content.includes(session.text ?? session.title), 'export missing its own marker or title');
    for (const other of state.sessions) {
      if (other.id === session.id) continue;
      assert.ok(!content.includes(other.title) && !(other.text && content.includes(other.text)), 'foreign session in export');
    }
  }
}

export async function rejectExports(api, user, sessionId, admission) {
  for (const { method, path } of exportRequests(sessionId)) {
    await refused(await request(api, user, method, path, undefined, admission?.origin), method, admission);
  }
}

export async function writerOperations(api, user, state, session) {
  await uploads(api, user, session.id, true);
  const staged = await imageUpload(api, user, session.id);
  await readExports(api, user, state, session);
  return staged;
}

export async function rejectOperations(api, user, sessionId, admission) {
  await uploads(api, user, sessionId, false, admission);
  await rejectExports(api, user, sessionId, admission);
}

export async function rejectHostCapabilities(api, user, sessionId, path, admission) {
  const headers = admission?.origin ? { origin: admission.origin } : undefined;
  const expected = admission ?? { status: 403 };
  for (const route of ['/open-in-app/apps', '/open-in-app/icon/acceptance']) {
    await refused(await api.request(route, user, undefined, headers), 'GET', expected);
  }
  await refused(await api.request('/open-in-app/open', user, {}, headers), 'POST', expected);

  for (const [method, args] of [
    ['terminal/list', { sessionId }],
    ['workspaceFiles/list', { workspaceFileScopeId: sessionId, path }],
    ['desktopFiles/canOpen', {}],
  ]) {
    if (admission) {
      const response = await api.request(`/api/${method}`, user, {
        type: 'client-request', rpcId: randomUUID(), method, payload: { args },
      }, headers);
      await refused(response, 'POST', admission);
    } else {
      const response = await api.call(user, method, args);
      checkResponse(response, 403);
      assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/json');
      checkDenial(response.body, 'forbidden');
    }
  }
}

export async function rejectSettingsAtAdmission(api, user, admission) {
  const headers = admission.origin ? { origin: admission.origin } : undefined;
  for (const [method, args] of [
    ['settings/describe', {}],
    ['settings/update', { ns: 'm9-settings', patch: { label: 'blocked' } }],
  ]) {
    const response = await api.request(`/api/${method}`, user, {
      type: 'client-request', rpcId: randomUUID(), method, payload: { args },
    }, headers);
    await refused(response, 'POST', admission);
  }
}

const pluginEndpoints = Object.entries(pluginMethods).flatMap(([namespace, names]) =>
  names.map(name => `${namespace}/${name}`));
const pluginProbes = ['pluginManager/listBundles', 'pluginInventory/list', 'actionCards/act', 'pluginRecommendations/describe'];

// Inert by construction: no valid deployment action or real resource identifier.
const deploymentProbes = [
  'workspace/archiveAllSessions', 'workspace/initializeDefault', 'agentPresets/read', 'deviceHub/list',
  'deviceHub/requestLogout', 'llm/discoverModels', 'officeKit/generation', 'officeKit/render',
  'subagents/prompt', 'subagents/interruptByUser', 'subagents/selectModelByUser', 'job/kill', 'deepseekChatImport/limits',
  ...['stopFromPanel', 'undefineFromPanel', 'getClientCode', 'reportClientGuardFailure', 'reportRenderFailure',
    'resolveInspectQuery', 'runHostHalf', 'settleUserRun', 'resolveRequestRun', 'invoke', 'syncInspectManifest']
    .map(name => `dynamicCordisRunner/${name}`),
  ...['catalog', 'history', 'create', 'edit', 'run', 'deleteInactive', 'deliveryLimits', 'list', 'view'].map(name => `schedule/${name}`),
  ...['getState', 'getProfile', 'getBalance', 'hasRunningAccountTasks', 'startSignIn', 'cancelSignIn', 'signOut',
    'getNotifications', 'getNotificationContent', 'reportNotificationEvent'].map(name => `account/${name}`),
  'connectorAccounts/start', 'connectorAccounts/cancel', 'mcpManager/probe', 'mcpManager/restart',
  'deviceHub/reportBrowserDetails', 'deviceHub/reportRecognition', 'authAdmin/unknown', 'future/newMethod', 'session/search',
  'messageFeedback/list', 'messageFeedback/put', 'messageFeedback/delete', 'sessionFeedback/record',
];

export async function rejectDeployment(api, user, admission) {
  const headers = admission?.origin ? { origin: admission.origin } : undefined;
  for (const method of deploymentProbes) {
    const response = await api.request(`/api/${method}`, user, {
      type: 'client-request', rpcId: randomUUID(), method, payload: { args: { invalidProbe: true } },
    }, headers);
    await refused(response, 'POST', admission);
  }
}

export async function rejectPluginAccess(api, user, { admission, full = false } = {}) {
  const headers = admission?.origin ? { origin: admission.origin } : undefined;
  for (const method of full ? pluginEndpoints : pluginProbes) {
    const args = method === 'pluginManager/listBundles' ? { options: {} } : {};
    if (admission) {
      const response = await api.request(`/api/${method}`, user, {
        type: 'client-request', rpcId: randomUUID(), method, payload: { args },
      }, headers);
      await refused(response, 'POST', admission);
    } else {
      const response = await api.call(user, method, args);
      checkResponse(response, 403);
      checkDenial(response.body, 'forbidden');
    }
  }
  if (full) {
    const response = await api.request('/api/pluginManager/listBundles?method=session/list', user, {
      type: 'client-request', rpcId: randomUUID(), method: 'session/list', payload: { args: { options: {} } },
    }, headers);
    await refused(response, 'POST', admission);
  }
}

export async function rejectReferenceAccess(api, user, agentId, query = '', admission) {
  const headers = admission?.origin ? { origin: admission.origin } : {};
  for (const method of ['sessionReferenceResolver/candidates', 'fileReferences/list']) {
    // Unlike api.call, do not decode a successful lookup, even to check its envelope.
    const response = await api.request(`/api/${method}`, user, {
      type: 'client-request', rpcId: randomUUID(), method, payload: { args: { agentId, query } },
    }, headers);
    if (response.ok) {
      await response.body?.cancel();
      assert.fail('unexpected reference success');
    }
    if (!admission) {
      assert.ok(response.headers.get('content-type')?.split(';')[0] === 'application/json', 'unexpected reference refusal type');
    }
    await refused(response, 'POST', admission);
  }
}

const general = 'ui-settings-general';
const version = '2026-09-28.1';

export function noticeArgs(expectedRevision) {
  return { ns: general, ops: [{ op: 'set', path: ['welcomeNoticeVersion'], value: version }], expectedRevision };
}

export function noticeNamespace(description, acknowledged) {
  assert.ok(description.writable === false && description.hasDocument === false, 'expected read-only web settings');
  const matches = description.namespaces.filter(row => row.ns === general);
  assert.equal(matches.length, 1, 'expected the onboarding namespace');
  const [row] = matches;
  assert.ok(Number.isSafeInteger(row.revision) && row.revision >= 0, 'missing namespace revision');
  assert.ok(acknowledged ? row.value.welcomeNoticeVersion === version : !Object.hasOwn(row.value, 'welcomeNoticeVersion'),
    'unexpected effective notice');
  for (const layer of [row.base, row.user]) {
    assert.ok(layer === undefined || !Object.hasOwn(layer, 'welcomeNoticeVersion'), 'deployment notice leaked into a layer');
  }
  return row;
}

// rc.1 rebuilds volatile forms on every describe. Compare the complete schema
// graph with local node numbers instead of Schemastery's process-wide UIDs.
function comparableRow(row) {
  const { uid, refs } = row.schema;
  const ids = new Map();
  function index(id) {
    assert.ok(Number.isSafeInteger(id) && Object.hasOwn(refs, id), 'missing schema reference');
    if (!ids.has(id)) ids.set(id, ids.size);
    return ids.get(id);
  }
  index(uid);
  const nodes = [];
  for (const id of ids.keys()) {
    const node = { ...refs[id] };
    for (const key of ['inner', 'sKey']) if (key in node) node[key] = index(node[key]);
    if (node.list) node.list = node.list.map(index);
    if (node.dict) node.dict = Object.fromEntries(Object.entries(node.dict).map(([key, ref]) => [key, index(ref)]));
    nodes.push(node);
  }
  assert.equal(nodes.length, Object.keys(refs).length, 'unreachable schema reference');
  return { ...row, schema: nodes };
}

function comparableDescription(view) {
  return { ...view, namespaces: view.namespaces.map(comparableRow) };
}

export function checkNoticeResult(row, before) {
  const expected = { ...before, value: { ...before.value, welcomeNoticeVersion: version } };
  assert.ok(isDeepStrictEqual(comparableRow(row), comparableRow(expected)),
    'Continue must return only the acknowledged namespace without changing its revision');
}

async function configuration(api, user, method, args = {}, { error, secret } = {}) {
  const response = await api.call(user, method, args);
  checkResponse(response, 200);
  if (secret) assert.ok(!JSON.stringify(response.body).includes(secret), 'secret exposed in configuration response');
  const { result } = response.body;
  if (error) {
    assert.ok(isDeepStrictEqual(result, { ok: false, error }), 'unexpected configuration error');
    return;
  }
  assert.ok(result?.ok === true, `${method}: expected successful configuration read or notice`);
  return result.value;
}

async function describe(api, user, settings) {
  const description = await configuration(api, user, 'settings/describe', {}, { secret: settings.token });
  const rows = description.namespaces.filter(row => row.ns === 'm9-settings');
  assert.ok(rows.length === 1 && rows[0].value.label === settings.label, 'live settings overlay missing');
  const [row] = rows;
  assert.ok(row.secrets.some(entry => isDeepStrictEqual(entry, { path: ['token'], set: true })), 'missing secret metadata');
  for (const layer of [row.value, row.base, row.user]) {
    assert.ok(layer === undefined || !Object.hasOwn(layer, 'token'), 'secret field in settings layer');
  }
  return description;
}

async function credentials(api, user, refs, settings) {
  const actual = await configuration(api, user, 'credentials/describe', { refs }, { secret: settings?.marker });
  const expected = Object.fromEntries(refs.map(ref => [ref, { configured: ref === settings?.present, writable: false }]));
  assert.ok(isDeepStrictEqual(actual, expected), 'unexpected credential projection');
}

async function catalog(api, user) {
  const value = await configuration(api, user, 'models/catalog');
  assert.ok(typeof value.default.provider === 'string' && typeof value.default.model === 'string'
    && Array.isArray(value.routableProviders) && value.routableProviders.every(id => typeof id === 'string')
    && Array.isArray(value.groups) && value.groups.every(group => typeof group.id === 'string'
      && typeof group.name === 'string' && Array.isArray(group.models))
    && Array.isArray(value.failures) && value.failures.every(row => typeof row.id === 'string'
      && typeof row.name === 'string' && row.message === 'Provider unavailable.'), 'invalid model catalog');
  return value.default;
}

async function checkWebCatalogs(api, user) {
  const read = method => configuration(api, user, method);
  const text = value => typeof value === 'string' && !!value.trim();
  const only = (row, keys) => Object.keys(row).every(key => keys.includes(key));
  const rows = (items, check) => Array.isArray(items) && items.every(check);
  const presets = await read('agentPresets/list');
  assert.ok(only(presets, ['presets']) && rows(presets.presets, row =>
    only(row, ['id', 'name', 'order', 'isDefault', 'broken']) && text(row.id) && typeof row.isDefault === 'boolean'
    && (row.name === undefined || typeof row.name === 'string') && (row.order === undefined || Number.isFinite(row.order))
    && (row.broken === undefined || row.broken === 'Preset unavailable.')), 'preset display fields');
  for (const id of ['standard', 'cordis', 'ptc']) {
    assert.ok(presets.presets.some(row => row.id === id && !row.broken), `missing or broken preset: ${id}`);
  }
  const permissions = await read('permissionPresets/catalog');
  const option = row => only(row, ['name', 'value']) && text(row.value) && typeof row.name === 'string';
  assert.ok(only(permissions, ['options', 'defaultOptions', 'defaultPreset']) && text(permissions.defaultPreset)
    && rows(permissions.options, option) && rows(permissions.defaultOptions, option), 'permission display fields');
  const providers = await read('llm/listProviders');
  assert.ok(rows(providers, row => only(row, ['id', 'name']) && text(row.id)
    && typeof row.name === 'string'), 'provider display fields');
  assert.ok(providers.some(row => row.id === 'deepseek-official') && !providers.some(row => row.id === 'deepseek-account'),
    'API-key provider retained; account provider withdrawn');
  assert.ok(rows(await read('llm/listConfigurableProviders'), row =>
    only(row, ['provider', 'displayName', 'settingsNs', 'settingsPath', 'declared']) && text(row.provider)
    && text(row.displayName) && text(row.settingsNs) && rows(row.settingsPath, text)
    && (row.declared === undefined || typeof row.declared === 'boolean')), 'configurable display fields');
  const web = await read('web/listProviders');
  const adapter = row => only(row, ['id', 'title']) && text(row.id) && (row.title === undefined || typeof row.title === 'string');
  assert.ok(only(web, ['search', 'fetch']) && rows(web.search, adapter) && rows(web.fetch, adapter), 'web display fields');
}

async function deploymentFiles() {
  const required = ['profiles/web/package.json', 'profiles/web/pnpm-lock.yaml'];
  const files = [
    ...required, 'cordis.patch.yml', 'profiles/web/cordis.patch.yml', '.credentials.yaml',
    'profiles/web/pnpm-workspace.yaml', 'profiles/web/compatibility.json',
  ];
  return Promise.all(files.map(async path => {
    try {
      return sha256(await readFile(join(process.env.DSH_HOME, path)));
    } catch (error) {
      if (error.code === 'ENOENT' && !required.includes(path)) return null;
      throw error;
    }
  }));
}

async function rejectSettingsWrites(api, user, ref, namespace, notice) {
  const ns = namespace.ns;
  const label = 'blocked';
  const edit = { op: 'set', path: ['label'], value: label };
  const exact = noticeArgs(notice.revision);
  for (const [method, args] of [
    ['settings/update', { ns, patch: { label } }],
    ['settings/replace', { ns, section: { label } }],
    ['settings/mutate', { ns, ops: [edit], expectedRevision: namespace.revision }],
    ['credentials/set', { ref, value: 'blocked' }],
    ['credentials/unset', { ref }],
    ['models/initializeDefaultModel', {}],
    ['settings/mutate', { ...exact, ops: [...exact.ops, edit] }],
    ['settings/mutate', { ...exact, ops: [{ ...exact.ops[0], value: 'wrong-version' }] }],
  ]) {
    const response = await api.call(user, method, args);
    checkResponse(response, 403);
    checkDenial(response.body, 'forbidden');
  }
}

export async function checkWebSettings(api, users, settings) {
  const { owner, reader } = users;
  const files = await deploymentFiles();
  const initialDefault = await catalog(api, owner);
  async function describeAndProbe(user) {
    const description = await describe(api, user, settings);
    await rejectPluginAccess(api, user, { full: true });
    return description;
  }
  for (const user of Object.values(users)) {
    const description = await describeAndProbe(user);
    await checkWebCatalogs(api, user);
    await rejectDeployment(api, user);
    const notice = noticeNamespace(description, false);
    await credentials(api, user, [settings.present, settings.absent], settings);
    if (user !== owner) assert.ok(isDeepStrictEqual(await catalog(api, user), initialDefault), 'different deployment default');
    await rejectSettingsWrites(api, user, settings.absent, description.namespaces.find(row => row.ns === 'm9-settings'), notice);
  }

  const batch = Array.from({ length: 64 }, (_, i) => i === 0 ? settings.present : `${settings.absent}_${i}`);
  await credentials(api, owner, batch, settings);
  for (const refs of [[...batch, settings.absent], ['invalid-name']]) {
    await configuration(api, owner, 'credentials/describe', { refs }, {
      error: { code: 'gateway/bad-request', message: 'Invalid request.', details: {} }, secret: settings.marker,
    });
  }

  const before = await describeAndProbe(owner);
  const notice = noticeNamespace(before, false);
  const actual = notice.revision;
  const expected = actual + 1;
  await configuration(api, owner, 'settings/mutate', noticeArgs(expected), {
    error: { code: 'settings/conflict', message: 'Settings changed. Please try again.', details: { ns: general, expected, actual } },
  });
  const after = await describeAndProbe(owner);
  assert.ok(isDeepStrictEqual(comparableDescription(after), comparableDescription(before)), 'conflict changed settings');
  const accepted = await configuration(api, owner, 'settings/mutate', noticeArgs(actual));
  checkNoticeResult(accepted, notice);
  const reread = noticeNamespace(await describeAndProbe(owner), true);
  assert.ok(isDeepStrictEqual(comparableRow(reread), comparableRow(accepted)), 'notice lost on reread');
  const other = noticeNamespace(await describeAndProbe(reader), false);
  assert.ok(isDeepStrictEqual(comparableRow(other), comparableRow(notice)), 'notice crossed accounts');

  assert.ok(isDeepStrictEqual(await catalog(api, owner), initialDefault), 'deployment model changed');
  assert.ok(isDeepStrictEqual(await deploymentFiles(), files), 'deployment files changed');
  assert.equal((await stat(join(api.root, 'm9-read-seen'))).mode & 0o777, 0o600);
  await assert.rejects(stat(join(api.root, 'm9-write-seen')), { code: 'ENOENT' });
  await assert.rejects(stat(join(api.root, 'm10-policy-seen')), { code: 'ENOENT' });
  api.diag('Plugin management: live methods refused before policy for all four accounts');
  api.diag('Read-only web settings: live controllers, four roles, credential limits, local notice and unchanged deployment passed');
}

export async function checkColdSettings(api, owner, priorRef) {
  const description = await configuration(api, owner, 'settings/describe');
  assert.ok(!description.namespaces.some(row => row.ns === 'm9-settings'), 'settings fixture survived restart');
  noticeNamespace(description, false);
  await credentials(api, owner, [priorRef]);
  await catalog(api, owner);
}

async function rejectSubstitutions(api, user, sessionId, foreign) {
  for (const change of [
    request => ({ sessionId, request }),
    request => ({ agentId: foreign, sessionId, request }),
    request => ({ agentId: foreign, request: { ...request, sessionId } }),
    request => ({ agentId: sessionId, request: { ...request, agentId: foreign } }),
  ]) {
    await fileAttempt(false, async bytes => {
      const args = change({ data: bytes.toString('base64') });
      await refused(await rawEncoded(api, user, args), 'POST');
    });
  }
  const query = new URLSearchParams({ sessionId });
  await fileAttempt(false, async bytes => {
    const args = { agentId: foreign, request: { data: bytes.toString('base64') } };
    await refused(await rawEncoded(api, user, args, { query: `?${query}` }), 'POST');
  });
  await fileAttempt(false, async bytes => {
    const args = { agentId: sessionId, request: { data: bytes.toString('base64') } };
    await refused(await rawEncoded(api, user, args, { method: 'session/list' }), 'POST');
  });
  await fileAttempt(false, async bytes => {
    const path = `${binary}?${query}&sessionId=${encodeURIComponent(foreign)}`;
    await refused(await request(api, user, 'POST', path, bytes), 'POST');
  });
  for (const method of methods) {
    await refused(await request(api, user, method, `${markdown}?${query}&includeDescendants=false`), method);
    for (const flag of ['true', '0', '', 'false&includeDescendants=false', 'true&includeDescendants=false']) {
      await refused(await request(api, user, method, `${archive}?${query}&includeDescendants=${flag}`), method);
    }
  }
}

export async function blockedRoutes(api, writers, foreign) {
  const inventory = new Map(JSON.parse(await readFile(join(api.root, 'fetch-routes.json'), 'utf8')));
  const reviewed = new Map([[binary, ['POST']], [markdown, methods], [archive, methods]]);
  for (const [path, verbs] of [
    ...reviewed, ['/api/file', methods], ['/api/plugin-manager/detail-file', ['GET']],
    ['/api/acceptance-unreviewed', ['GET', 'POST']],
  ]) {
    assert.deepEqual(new Set(inventory.get(path)), new Set(verbs), `actual registration for ${path}`);
  }
  const sample = join(api.root, 'preview.txt');
  await writeFile(sample, randomUUID(), { mode: 0o600 });
  for (const [user, sessionId] of writers) {
    await rejectSubstitutions(api, user, sessionId, foreign);
    for (const [path, verbs] of inventory) {
      if (reviewed.has(path)) continue;
      const params = new URLSearchParams();
      if (path === '/api/file') params.set('path', sample);
      const bare = params.size ? `${path}?${params}` : path;
      params.set('sessionId', sessionId);
      for (const method of verbs) {
        await refused(await request(api, user, method, bare), method);
        await refused(await request(api, user, method, `${path}?${params}`), method);
      }
    }
  }
  await assert.rejects(stat(join(api.root, 'fetch-invoked')), { code: 'ENOENT' });
}
