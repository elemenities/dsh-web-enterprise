import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directCases, directVerdict, validateDirectCases } from '../acceptance/rc1-direct-cases.mjs';
import { compareDirect, directSignal } from '../acceptance/rc1-direct-registry.mjs';
import { authError, checkLogout, checkSession, checkShell, readLogin, scriptPaths } from '../acceptance/rc1-direct.mjs';
import { createDirectBrowser } from '../acceptance/rc1-direct-browser.mjs';
import { unarySignal } from '../acceptance/rc1-unary.mjs';

const privateValue = 'private-sentinel';
function rejects(action, message) {
  try {
    action();
  } catch (error) {
    assert.ok(!error.message.includes(privateValue) && error.message.startsWith(message), 'unexpected diagnostic');
    return;
  }
  assert.fail('required failure missing');
}

// Independent, miniature snapshot. No server, policy, event or responder may run.
const isolate = Symbol();
const expected = new Map([
  ['exact:/form', { auth: 'anonymous', responder: 'handler' }],
  ['prefix:/files', { auth: 'required', responder: 'resource' }],
  ['upgrade:/events', { auth: 'required', responder: 'handler' }],
  ['fallback:', { auth: 'dynamic', responder: 'resource' }],
]);

function observe(change = () => {}, rows = expected) {
  let called = false;
  const unused = () => { called = true; throw new Error(privateValue); };
  const ctx = { [isolate]: { webServer: Symbol() } };
  const other = { [isolate]: { webServer: Symbol() } };
  const foreign = { ctx: other, callback: unused };
  const local = { ctx, callback: unused };
  const hooks = Object.assign(Object.create(null), {
    'webserver/authorize': [foreign, local],
    'webserver/upgrade': [{ ...foreign, global: true }],
    'webserver/request': [foreign, local],
  });
  const events = { _hooks: hooks, dispatch: unused };
  const exact = { kind: 'exact', path: '/form', auth: 'anonymous', handler: unused };
  const prefix = { kind: 'prefix', path: '/files', auth: 'required', resource: unused };
  const upgrade = { path: '/events', auth: 'required', handler: unused };
  const server = {
    ctx, exact: new Map([['/form', exact]]), prefixes: new Map([['/files', prefix]]),
    upgrades: new Map([['/events', upgrade]]), fallback: { auth: unused, resource: unused },
  };
  change({ server, events, exact, prefix, upgrade, hooks, local, unused });
  const result = compareDirect(server, events, isolate, rows);
  assert.equal(called, false);
  return result;
}

test('snapshot compares keys and explicit declarations, not totals or effective defaults', () => {
  assert.equal(observe(), undefined);
  assert.equal(observe(({ server }) => { delete server.fallback; }), 'missing-route');
  assert.equal(observe(({ server }) => server.upgrades.clear()), 'missing-route');
  assert.equal(observe(({ server, exact }) => {
    server.exact.clear();
    server.exact.set('/' + privateValue, { ...exact, path: '/' + privateValue });
  }), 'extra-route');
  assert.equal(observe(({ upgrade }) => { delete upgrade.auth; }), 'route-drift');
  for (const auth of [undefined, 'deny', 'anonymous']) {
    assert.equal(observe(({ prefix }) => { prefix.auth = auth; }), 'route-drift');
  }
  assert.equal(observe(({ exact, unused }) => { delete exact.handler; exact.resource = unused; }), 'route-drift');
  assert.equal(observe(({ server }) => { server.fallback.auth = 'anonymous'; }), 'route-drift');
});

test('unreadable registries, metadata and responders fail without calling getters', () => {
  for (const change of [
    ({ exact }) => { exact.path = privateValue; },
    ({ prefix }) => { prefix.kind = 'exact'; },
    ({ upgrade }) => { upgrade.kind = 'upgrade'; },
    ({ server }) => { server.fallback.path = '/'; },
    ({ server, unused }) => Object.defineProperty(server, 'exact', { get: unused }),
    ({ exact, unused }) => Object.defineProperty(exact, 'auth', { get: unused }),
    ({ server, unused }) => { server.prefixes = { entries: unused }; },
    ({ exact, unused }) => { exact.resource = unused; },
    ({ prefix }) => { delete prefix.resource; },
    ({ upgrade }) => { upgrade.auth = privateValue; },
  ]) assert.equal(observe(change), 'registry-shape');
});

test('idle counts include global and matching hooks only; malformed listeners fail closed', () => {
  for (const change of [
    ({ hooks }) => { delete hooks['webserver/request']; },
    ({ hooks }) => hooks['webserver/request'].pop(),
    ({ hooks }) => { hooks['webserver/request'][1] = hooks['webserver/request'][0]; },
    ({ hooks }) => { hooks['webserver/request'][1] = hooks['webserver/upgrade'][0]; },
    ({ hooks, local }) => hooks['webserver/request'].push(local),
    ({ hooks }) => { delete hooks['webserver/upgrade']; },
    ({ hooks }) => { hooks['webserver/upgrade'][0].removed = true; },
    ({ local }) => { local.callback = privateValue; },
    ({ events }) => { events._hooks = {}; },
    ({ hooks, unused }) => Object.defineProperty(hooks, 'webserver/request', { get: unused }),
  ]) assert.equal(observe(change), 'listener-drift');
});

test('URL, unary and direct signals settle independently, in any order', () => {
  const url = 'dsh web: http://127.0.0.1:1234/login';
  const unary = 'rc1: unary fixture ready';
  const direct = 'rc1: direct fixture ready';
  function feed(lines, enabled = true) {
    let waiting = true, waitingDirect = enabled, origin = false;
    for (const line of lines) {
      if (unarySignal(line, true, waiting, new Map())) waiting = false;
      else if (directSignal(line, true, waitingDirect)) waitingDirect = false;
      else if (line === url) origin = true;
    }
    return origin && !waiting && !waitingDirect;
  }
  for (const lines of [[url, unary, direct], [url, direct, unary], [direct, url, unary],
    [direct, unary, url], [unary, url, direct], [unary, direct, url]]) {
    assert.equal(feed(lines.slice(0, 2)), false);
    assert.equal(feed(lines), true);
  }
  const bad = 'unexpected direct fixture signal';
  const failed = 'rc1: direct fixture failed ';
  rejects(() => feed([url, unary, direct, direct]), bad);
  rejects(() => feed([direct, url, unary, failed + 'observer']), bad);
  rejects(() => feed([direct], false), bad);
  rejects(() => directSignal(direct, false, true), bad);
  for (const line of ['prefix ' + direct, direct + ' ', failed + privateValue, failed + 'observer ' + privateValue]) {
    rejects(() => directSignal(line, true, true), bad);
  }
  for (const category of ['observer', 'registry-shape', 'extra-route', 'route-drift', 'missing-route', 'listener-drift']) {
    rejects(() => directSignal(failed + category, true, true), `direct fixture failed ${category}`);
  }
});

test('external scripts, not preloads or inline text, supply exact same-origin asset paths', () => {
  const origin = 'http://127.0.0.1:1234';
  const dist = '<script type="module" crossorigin src="./assets/main.js"></script>';
  const plugin = '<script src="plugins/??a/client.js,b/client.js&amp;rev=123"></script>';
  assert.deepEqual(scriptPaths(plugin + dist, origin), { dist: '/assets/main.js', plugin: '/plugins/??a/client.js,b/client.js&rev=123' });
  for (const page of [
    dist + '<link rel="preload" as="script" href="plugins/??a/client.js&rev=123">',
    plugin + dist.replace('./assets', 'https://untrusted.invalid/assets'),
    plugin + dist.replace('./assets', `http://${privateValue}@127.0.0.1:1234/assets`),
    plugin.replace('123', '123#fragment') + dist, plugin.replace('123', '123#') + dist,
    dist + '<script>var src="plugins/??a/client.js&rev=123";</script>',
    '<form id="form"></form>',
  ]) rejects(() => scriptPaths(page, origin), 'invalid-direct-script');
});

test('login checks identity, expiry, cookie, cache safety and no echoed token without dumping operands', async () => {
  const principal = { username: 'example', userId: 'synthetic' };
  const good = { authenticated: true, principal, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const cookie = `dsh_session=${privateValue}; HttpOnly; SameSite=Strict; Path=/; Max-Age=60`;
  function login({ status = 200, body = good, type = 'application/json', cookies = [cookie], cache = 'private, no-store' } = {}) {
    const headers = new Headers({ 'content-type': type, 'cache-control': cache });
    for (const value of cookies) headers.append('set-cookie', value);
    const res = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
    return readLogin(res, principal.username, () => {});
  }
  assert.deepEqual(await login(), { principal, cookie: `dsh_session=${privateValue}` });
  for (const changes of [
    { type: 'text/html', body: '<form></form>' }, { status: 302 }, { body: privateValue },
    { body: { ...good, principal: { ...principal, username: 'other' } } },
    { body: { ...good, expiresAt: new Date(0).toISOString() } }, { cookies: [cookie.split(';')[0]] },
    { cookies: [cookie, cookie] }, { body: { ...good, principal: { ...principal, extra: privateValue } } },
    { cache: 'private' }, { cache: 'no-store' }, { cache: 'private, no-store, public' },
    { cache: 'private, no-store, S-MaxAge = 30' }, { cache: 'private="x", no-store' },
  ]) await assert.rejects(login(changes), error => error.message === 'direct-login');
});

test('guest discovery, auth errors, logout and shell HEAD reject incomplete cache protection', async () => {
  for (const cache of [null, 'private', 'no-store', 'public, private, no-store', 'private, s-maxage=1, no-store']) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (cache) headers.set('cache-control', cache);
    const api = { request: () => Response.json({ authenticated: false }, { headers }), diag() {} };
    await assert.rejects(checkSession(api, undefined, false), { message: 'direct-session' });
    await assert.rejects(authError(Response.json({ code: 'forbidden', message: privateValue }, { headers, status: 403 }),
      403, 'forbidden'), { message: 'direct-auth-forbidden' });
    headers.set('set-cookie', 'dsh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    await assert.rejects(checkLogout(api, undefined), { message: 'direct-logout' });
    headers.delete('set-cookie');
    headers.set('content-type', 'text/html');
    api.request = () => new Response(null, { headers });
    await assert.rejects(checkShell(api, {}, '/', 'HEAD'), { message: 'direct-shell' });
  }
});

test('only authenticated admin discovery with access carries an audit digest', async () => {
  function probe(roles, digest, access) {
    const user = roles && { principal: { roles } };
    const headers = new Headers({ 'cache-control': 'NO-STORE, Private' });
    if (digest !== undefined) headers.set('x-dsh-audit-scopes', digest);
    const api = { request: () => Response.json({ authenticated: !!user, principal: user?.principal }, { headers }), diag() {} };
    return checkSession(api, user, !!user, access);
  }
  const digest = 'a'.repeat(64);
  await probe(['admin'], digest);
  await probe(['admin'], undefined, false);
  for (const args of [[undefined, digest], [['member'], digest], [['admin'], digest, false],
    [['admin'], undefined], [['admin'], privateValue]]) {
    await assert.rejects(probe(...args), { message: 'direct-session' });
  }
});

function stage(audit, kind, omit) {
  const key = audit.begin(kind);
  const labels = kind === 'logout' ? ['logout'] : ['document', 'session', 'dist', 'plugin'];
  if (kind === 'login') labels.unshift('login');
  for (const label of labels) if (label !== omit) audit.record(key, label, true);
  audit.end(key);
  return key;
}

test('reader requires both reloads and the offline-removal purge, not just reconnects', () => {
  const reader = createDirectBrowser('reader');
  for (const kind of ['login', 'reload', 'reload', 'reload', 'logout']) stage(reader, kind);
  reader.finish();
  const partial = createDirectBrowser('reader');
  stage(partial, 'login');
  stage(partial, 'reload');
  stage(partial, 'reload');
  rejects(() => partial.begin('logout'), 'direct-browser-order');
  rejects(() => stage(createDirectBrowser('admin'), 'login', 'plugin'), 'missing-direct-browser');
});

test('outsider peer needs an independent shell boot and cannot complete the primary login', () => {
  const primary = createDirectBrowser('outsider');
  const peer = createDirectBrowser('outsider-peer');
  rejects(() => peer.begin('login'), 'direct-browser-order');
  const boot = stage(peer, 'reload');
  peer.finish();
  const login = primary.begin('login');
  rejects(() => primary.record(boot, 'session', true), 'direct-browser-order');
  primary.record(login, 'login', true);
  rejects(() => primary.end(login), 'missing-direct-browser login document');
  rejects(() => stage(createDirectBrowser('outsider-peer'), 'reload', 'session'), 'missing-direct-browser reload session');
});

test('old or invalid response evidence cannot complete the next browser stage', () => {
  const reader = createDirectBrowser('reader');
  const previous = stage(reader, 'login');
  const reload = reader.begin('reload');
  rejects(() => reader.record(previous, 'session', true), 'direct-browser-order');
  rejects(() => reader.record(reload, 'session', false), 'direct-browser-response');
  rejects(() => reader.record(reload, privateValue, true), 'direct-browser-response');
  rejects(() => reader.begin('reload'), 'direct-browser-order');
  rejects(() => createDirectBrowser(privateValue), 'direct-browser-order');
});

test('second new-member login and final logout require their own evidence', () => {
  const member = createDirectBrowser('new member');
  for (const kind of ['login', 'reload', 'logout']) stage(member, kind);
  rejects(() => stage(member, 'login', 'session'), 'missing-direct-browser');
  const admin = createDirectBrowser('admin');
  stage(admin, 'login');
  rejects(() => admin.finish(), 'missing-direct-browser');
});

const cleared = () => directCases.map(row => ({ ...row, blockers: [] }));

test('recorded holds sort by ID and topic, without changing registration matching', () => {
  const rows = cleared();
  assert.deepEqual(directVerdict(rows), { code: 0, lines: ['No recorded direct policy blockers'] });
  const compare = () => observe(undefined, new Map([...expected, ['fallback:', validateDirectCases(rows).get('fallback:')]]));
  assert.equal(compare(), undefined);
  rows.find(row => row.id === 'frontend').blockers.push('sensitive-cache', 'anonymous-content');
  assert.deepEqual(directVerdict(rows), { code: 2, lines: ['HOLD anonymous-content frontend', 'HOLD sensitive-cache frontend'] });
  assert.equal(compare(), undefined);
  rows.find(row => row.id === 'auth').blockers.push('sensitive-cache');
  assert.equal(directVerdict(rows.reverse()).lines[0], 'HOLD sensitive-cache auth');
});

test('reviewed policy fields cannot change between validation and the reported verdict', () => {
  const rows = cleared();
  let reads = 0;
  Object.defineProperty(rows.find(row => row.id === 'auth'), 'blockers', {
    get: () => ++reads === 1 ? ['sensitive-cache'] : [],
  });
  rejects(() => directVerdict(rows), 'invalid-direct-register');
  assert.equal(reads, 0);
});

test('invalid expectations never become a clear verdict or expose the row', () => {
  for (const change of [
    (rows, get) => { get('desktop-open').id = 'desktop-apps'; },
    (rows, get) => { get('desktop-open').path = get('desktop-apps').path; },
    (rows, get) => rows.splice(rows.indexOf(get('account-callback')), 1),
    (rows, get) => { get('mcp-callback').path = '/mcp/oauth/callback'; },
    (rows, get) => { get('login').evidence = ' '; },
    (rows, get) => { delete get('api').blockers; },
    (rows, get) => { get('api').blockers = ['callback-scope']; },
    (rows, get) => { get('auth').blockers = [privateValue]; },
    (rows, get) => { get('login').blockers = ['login-method', 'login-method']; },
    (rows, get) => { get('mux').auth = 'anonymous'; },
    (rows, get) => { get('frontend').responder = 'handler'; },
    (rows, get) => { get('api').id = privateValue; },
    ...['relative', '/a/../b', '/a/./b', '/a b', '/a/', '//a', '/a#b', '/a?b', 'https://example.invalid/']
      .map(path => (rows, get) => { get('api').path = path; }),
  ]) {
    const rows = cleared();
    change(rows, id => rows.find(row => row.id === id));
    rejects(() => directVerdict(rows), 'invalid-direct-register');
  }
});
