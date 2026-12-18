// Runs only against the installed archive, never an imported controller.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';
import { startIssuer } from './issuer.mjs';
import { hashPassword } from './a/source/compiled/recovery/host/auth/password.js';

const { ROOT: root, CLI: cli } = process.env;
const certFile = join(root, 'cert.pem');
const keyFile = join(root, 'key.pem');
const tls = { cert: readFileSync(certFile), key: readFileSync(keyFile) };
const random = () => randomBytes(32).toString('base64url');
const raw = (url, headers = {}, body) => fetch(url, { redirect: 'manual', headers, body,
  method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(10_000) });
async function check(request, status) {
  const response = await request;
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  if (status >= 400) assert.equal(response.headers.has('set-cookie'), false);
  return response;
}
function cookie(response, name) {
  const field = response.headers.getSetCookie().find(v => v.startsWith(`__Host-${name}=`));
  assert.ok(field && /^__Host-\w+=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/.test(field), 'unsafe cookie');
  return field.split(';')[0];
}

async function launchBrowser() {
  const key = new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' });
  const spki = createHash('sha256').update(key).digest('base64');
  return chromium.launch({ executablePath: process.env.RC1_CHROMIUM,
    args: [`--ignore-certificate-errors-spki-list=${spki}`, '--disable-background-networking'] });
}

// Portable login and refusal checks: no worker, Docker or Chat grant needed.
async function shellLogin(origin, password) {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    for (const route of ['/', '/stillroom.js', '/stillroom.css']) {
      const result = await check(raw(origin + route), 200);
      assert.match(result.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/);
      assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(!result.headers.has('set-cookie'));
      await check(raw(origin + route + '?token=test'), 403);
      await check(raw(origin + route, { origin }, '{}'), 403);
    }
    await check(raw(origin + '/', { 'x-forwarded-host': 'example.invalid' }), 403);
    await check(raw(origin + '/api/v1/conversations'), 401);
    await page.goto(origin);
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: 'Unassigned' }).click();
    await page.getByRole('heading', { name: 'Sign-in failed' }).waitFor();
    await page.getByRole('link', { name: 'Return to Stillroom' }).click();
    assert.equal(page.url(), origin + '/');
    await page.locator('#username').fill('alice');
    await page.locator('#password').fill(password);
    await page.locator('#local button').click();
    await page.locator('#denied').waitFor();
    assert.equal(await page.locator('#account').textContent(), 'alice');
    assert.equal(await page.locator('#composer').isVisible(), false);
    const session = (await page.context().cookies(origin)).find(c => c.name === '__Host-session');
    assert.ok(session?.httpOnly);
    const headers = { cookie: `__Host-session=${session.value}` };
    for (const path of ['/plugins/client.js', '/api', '/api/remote.mux', '/lib/worker.mjs', '/index.html',
      '/stillroom.js.map', '/login', '/workspace', '/projects', '/admin', '/agent', '/temporary']) {
      await check(raw(origin + path, headers), 403);
    }
    for (const route of ['projects', 'admin/policy', 'agent', 'temporary', 'workspace']) {
      const response = await check(raw(`${origin}/api/v1/${route}`, headers), 403);
      assert.deepEqual(await response.json(), { version: 1, code: 'denied', request: response.headers.get('x-request-id') });
    }
    await page.locator('#logout').click();
    await page.locator('#login').waitFor();
    await check(raw(origin + '/api/v1/me', headers), 401);
    console.log(`Browser ${browser.version()}: shell assets, callback failure, local login, no-worker denial and logout passed`);
  } finally { await browser.close(); }
}

async function verifyRevocation(origin, policy, save) {
  const browser = await launchBrowser();
  const tenant = policy.tenants[0];
  const original = tenant.enabled;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(origin);
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: 'Alice' }).click();
    await page.locator('#message').fill('abandoned');
    await page.context().setOffline(true);
    await page.getByText('Offline. Reconnect to verify access.', { exact: true }).waitFor();
    assert.equal(await page.locator('#message').inputValue(), '');
    await page.context().setOffline(false);
    await page.locator('#message').waitFor();
    await page.locator('#history button').first().waitFor();
    const session = (await page.context().cookies(origin)).find(c => c.name === '__Host-session');
    assert.ok(session);
    const headers = { cookie: `__Host-session=${session.value}` };
    const { csrf } = await (await check(raw(origin + '/api/v1/me', headers), 200)).json();
    const send = token => raw(origin + '/api/v1/conversations', {
      cookie: token.cookie, origin, 'x-csrf': token.csrf, 'content-type': 'application/json',
    }, JSON.stringify({ key: crypto.randomUUID(), mode: 'chat', model: 'local', text: 'must not dispatch' }));
    tenant.enabled = ['chat.personal.read'];
    save();
    await page.getByText(/access changed or expired/).waitFor();
    await check(send({ ...headers, csrf }), 401);
    assert.equal(await page.locator('#history button, #transcript article').count(), 0);
    assert.equal(await page.locator('#new-chat').getAttribute('aria-keyshortcuts'), null);
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: 'Alice' }).click();
    await page.locator('#history button').first().waitFor();
    await page.keyboard.press('Alt+Shift+N');
    assert.equal(await page.locator('#composer').isVisible(), false);
    assert.equal(await page.locator('#new-chat').isVisible(), false);
    const current = (await page.context().cookies(origin)).find(c => c.name === '__Host-session');
    const cookie = `__Host-session=${current.value}`;
    const me = await (await check(raw(origin + '/api/v1/me', { cookie }), 200)).json();
    const denial = await check(send({ cookie, csrf: me.csrf }), 403);
    assert.equal((await denial.json()).code, 'denied');
    assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length && !document.cookie));
    console.log('Offline reset, live revocation, command removal, read-only reauthentication and direct send denial passed');
  } finally {
    tenant.enabled = original;
    save();
    await browser.close();
  }
}

async function browserLogin(origin, secrets, chat = false) {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(origin + '/api/v1/login');
    await Promise.all([page.waitForURL(origin + '/'), page.getByRole('link', { name: 'Alice' }).click()]);
    const cookies = await page.context().cookies(origin);
    assert.equal(cookies.length, 1);
    const [session] = cookies;
    assert.ok(session.name === '__Host-session' && session.secure && session.httpOnly && session.sameSite === 'Lax');
    secrets.push(session.value);
    if (chat) {
      const result = await page.evaluate(async () => {
        const { csrf } = await (await fetch('/api/v1/me')).json();
        const base = '/api/v1/conversations';
        const send = await fetch(base, { method: 'POST', headers: { 'x-csrf': csrf, 'content-type': 'application/json' },
          body: JSON.stringify({ key: crypto.randomUUID(), text: 'browser probe', mode: 'chat', model: 'local' }) });
        const receipt = await send.json();
        if (send.status !== 202 || Object.keys(receipt).sort().join() !== 'attempt,id') return false;
        const events = await fetch(`${base}/${receipt.id}/events`, { signal: AbortSignal.timeout(15000) });
        const frames = (await events.text()).split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
        const final = frames.at(-1);
        return frames.every(s => Object.keys(s).sort().join() === 'attempt,cursor,draft,id,messages,status' &&
          s.id === receipt.id && s.attempt === receipt.attempt && s.messages.every(m =>
            Object.keys(m).sort().join() === 'id,role,text' && /^\d+$/.test(m.id)) &&
          ['', 'reply:', 'reply:browser probe'].includes(s.draft)) &&
          frames.some(s => s.status === 'running' && s.draft === 'reply:') && final.status === 'completed' &&
          final.messages.map(m => m.text).join('|') === 'browser probe|reply:browser probe';
      });
      assert.equal(result, true, 'unexpected browser API projection');
      console.log(`Browser ${browser.version()}: installed native Chat stream and public response fields passed`);
    }
    const statuses = await page.evaluate(async () => {
      const api = '/api/v1/';
      const me = await fetch(api + 'me');
      const { csrf } = await me.json();
      const logout = headers => fetch(api + 'logout', { method: 'POST', headers });
      return [me.status, (await fetch(api + 'capabilities')).status, (await logout({})).status,
        (await logout({ 'x-csrf': csrf })).status, (await fetch(api + 'me')).status];
    });
    assert.deepEqual(statuses, [200, 200, 403, 204, 401]);
    assert.equal((await page.context().cookies(origin)).length, 0);
    console.log(`Browser ${browser.version()}: OIDC, HttpOnly session, capabilities, CSRF and logout passed`);
  } finally { await browser.close(); }
}

// Only the fixture UID can read or dispose of the private native logs.
function fixtureState(root, binding, command, writable = false, snapshot) {
  assert.match(binding, /^[a-f0-9]{64}$/);
  return execFileSync(process.env.DSH_ENTERPRISE_DOCKER, [
    '--host', 'unix:///var/run/docker.sock', 'run', '--rm', '--pull=never', '--network=none',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user', '41001:41001',
    '--log-driver=none', '--cpus=1', '--memory=128m', '--pids-limit=16',
    '--mount', `type=bind,src=${join(root, binding, 'state')},dst=/state,readonly=${!writable}`,
    ...(snapshot ? ['--mount', `type=bind,src=${join(snapshot, binding, 'state')},dst=/snapshot,readonly`] : []),
    process.env.FIXTURE_IMAGE, ...command,
  ], { env: {}, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
}

function inspectStores(root, audit) {
  const db = new DatabaseSync(join(root, 'catalog.sqlite'), { readOnly: true });
  const rows = db.prepare(`SELECT tenant,owner,session,id,status FROM conversations JOIN history USING(id)
    WHERE published=1 OR deleted=1`).all();
  assert.equal(db.prepare(`SELECT count(*) n FROM conversations WHERE status='running'`).get().n, 0);
  assert.equal(db.prepare(`SELECT count(*) n FROM recovery JOIN conversations USING(id) WHERE published=0`).get().n, 0);
  db.close();
  assert.equal(new Set(rows.map(row => row.tenant)).size, 2);
  assert.equal(new Set(rows.map(row => row.session)).size, rows.length);
  assert.equal(readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).length, rows.length,
    'unexpected store count');
  const auditLog = readFileSync(audit, 'utf8');
  let sample;
  for (const { tenant, owner, session, id, status } of rows) {
    assert.ok(session !== id && !auditLog.includes(session), 'native identifier exposed');
    const store = createHash('sha256').update(JSON.stringify([tenant, owner, session])).digest('hex');
    const files = fixtureState(root, store, ['/usr/bin/find', '/state/dsh/sessions', '-type', 'f', '-name', 'session.v4.jsonl.zstd'])
      .toString().trim().split('\n');
    assert.ok(files.length === 1 && files[0].endsWith(`/${session}/session.v4.jsonl.zstd`), 'incorrect tenant/owner binding');
    if (status !== 'completed') continue;
    const bytes = fixtureState(root, store, ['/usr/bin/cat', files[0]]);
    const [header, ...events] = zstdDecompressSync(bytes).toString().trimEnd().split('\n').map(JSON.parse);
    assert.equal(header.id, session);
    assert.equal(header.agentPreset, 'chat');
    if (events.filter(e => e.type === 'turn/start').length === 1) sample ??= bytes;
    assert.equal(header.cwd, '/state/work');
    const permission = events.find(e => e.type === 'permission/preset');
    assert.equal(permission.data.preset, 'read-only');
    const requests = events.filter(e => e.type === 'request/header');
    assert.ok(requests.length && requests.every(({ data: { header } }) =>
      header.config.provider === 'm24' && header.config.model === 'local' && !header.tools?.length));
    assert.ok(!events.some(e => e.type.startsWith('tool/')));
  }
  console.log('Native session counts, owner/store binding, Chat preset, read-only permissions and tool-free requests passed');
  return sample;
}

export async function exercise({ home, profile, digest, rollback }) {
  const path = join(home, 'policy.json');
  const audit = path + '.audit';
  const secret = random();
  const password = random();
  const passwordHash = await hashPassword(password);
  const secrets = [secret, password, passwordHash, 'user@example.invalid'];
  const env = { ...process.env, DSH_HOME: home, DSH_ENTERPRISE_POLICY: path, DSH_ENTERPRISE_OIDC_SECRET: secret };
  const args = [cli, '--profile', 'enterprise'];
  const refuse = (message, config = env) => assert.throws(() => execFileSync(process.execPath, args,
    { cwd: home, env: config, stdio: 'pipe', timeout: 15_000 }),
  error => error.status === 1 && error.stderr.includes(message) && !error.stdout.includes('dsh enterprise:'));
  refuse('direct TLS');
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([{ id: 'webserver',
    config: { host: '127.0.0.1', port: 0, tls: { certFile, keyFile } } }]));
  refuse('identity unavailable');
  let origin;
  const provider = await startIssuer({ origin: () => origin, secret, tls, employees: ['unassigned', 'auditor'],
    operators: ['auditor'] });
  const { issuer } = provider;
  const user = (subject, groups = ['employees']) => ({ issuer, subject, name: subject, groups, adminApproved: false, disabled: false });
  const alice = user('alice');
  const local = { ...user('alice'), issuer: 'local', passwordHash };
  const tenant = (id, accounts) => ({ id, accounts, enabled: ['chat.personal.read', 'role.manage'], roles: [
    { group: 'employees', allow: ['chat.personal.read'], deny: [] }, { group: 'admins', allow: ['role.manage'], deny: [] },
  ] });
  const policy = { version: 1, revision: 0, local: true, oidc: { issuer, clientId: 'm25' }, lifetimeSeconds: 900,
    tenants: [tenant('north', [alice, local, { ...user('admin', ['admins']), adminApproved: true }]), tenant('south', [user('bob')])] };
  const save = () => {
    policy.revision++;
    writeFileSync(path + '.new', JSON.stringify(policy), { mode: 0o600, flag: 'wx' });
    renameSync(path + '.new', path);
  };
  let diagnostics = '';
  async function run(test, installation = { home, digest }, corpus) {
    const launch = { ...env, DSH_HOME: installation.home };
    if (corpus) launch.DSH_ENTERPRISE_SYNTHETIC_FD = '3';
    const child = spawn(process.execPath, args, { cwd: installation.home, env: launch,
      stdio: ['ignore', 'pipe', 'pipe', corpus ? 'pipe' : 'ignore'] });
    if (corpus) {
      const body = Buffer.from(JSON.stringify(corpus.map(text => createHash('sha256').update(text).digest('hex'))));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      child.stdio[3].end(Buffer.concat([header, body]));
    }
    let killed = false;
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    let timer;
    try {
      const ready = new Promise((resolve, reject) => {
        lines.on('line', line => {
          diagnostics += line;
          const match = /^dsh enterprise: (https:\/\/127\.0\.0\.1:\d+) sha256:([a-f0-9]{64})$/.exec(line);
          if (match) resolve(match);
        });
        timer = setTimeout(() => reject(new Error('identity startup timeout')), 30_000);
      });
      const [, url, hash] = await Promise.race([ready, closed.then(() => { throw new Error('early identity exit'); })]);
      assert.equal(hash, installation.digest);
      origin = url;
      const sockets = execFileSync('lsof', ['-nP', '-a', '-p', String(child.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', timeout: 5000 });
      assert.deepEqual(sockets.split('\n').filter(line => line.startsWith('n')), [`n${new URL(origin).host}`]);
      await test(() => { killed = child.kill('SIGKILL'); assert.ok(killed); }, () => assert.ok(child.kill('SIGSTOP')));
    } finally {
      clearTimeout(timer);
      if (!killed) child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 8000);
      try {
        if (killed) assert.deepEqual(await closed, [null, 'SIGKILL']);
        else assert.equal((await closed)[0], 0, 'identity shutdown');
      } finally { clearTimeout(force); }
    }
  }
  const api = (route, token = '', headers = {}, body) => raw(`${origin}/api/v1/${route}`, { cookie: token, ...headers }, body);
  async function begin(subject) {
    const r = await check(api('login'), 303);
    const login = cookie(r, 'login');
    const authorize = new URL(r.headers.get('location'));
    assert.equal(authorize.origin, issuer);
    assert.equal(authorize.searchParams.get('redirect_uri'), origin + '/api/v1/callback');
    authorize.searchParams.set('fixture', subject);
    const code = await raw(authorize);
    assert.equal(code.status, 302);
    const callback = new URL(code.headers.get('location'));
    secrets.push(login.split('=')[1], callback.searchParams.get('code'), callback.searchParams.get('state'));
    return { login, callback };
  }
  async function sign(subject, previous = '', status = 303) {
    const { login, callback } = await begin(subject);
    const result = await check(raw(callback, { cookie: [login, previous].filter(Boolean).join('; ') }), status);
    await check(raw(callback, { cookie: login }), 401);
    if (status !== 303) return;
    assert.equal(result.headers.get('location'), '/');
    const session = cookie(result, 'session');
    secrets.push(session.split('=')[1]);
    return session;
  }
  const me = async token => (await check(api('me', token), 200)).json();
  const passwordLogin = (value = password, headers = {}) => api('local', '', { origin, 'x-login': 'local',
    'content-type': 'application/json', ...headers }, JSON.stringify({ username: 'alice', password: value }));
  let beforeRestart;
  try {
    save();
    refuse('identity unavailable'); // no audit store
    writeFileSync(audit, '', { mode: 0o600, flag: 'wx' });
    refuse('identity unavailable', { ...env, DSH_ENTERPRISE_OIDC_SECRET: '' });
    await run(async () => {
      await check(api('me'), 401);
      await check(api('capabilities', 'dsh_session=' + random()), 401);
      await check(api('login?redirect_uri=https://example.invalid'), 403);
      await check(api('login', '', { 'x-forwarded-proto': 'https' }), 403);
      await check(api('callback/other'), 403);
      for (const fault of ['issuer', 'audience', 'signature', 'expired', 'nonce', 'groups']) {
        provider.fault = fault;
        await sign('alice', '', 401);
      }
      provider.fault = null;
      for (const mutate of [url => url.searchParams.set('state', random()), url => url.searchParams.append('code', random())]) {
        const { login, callback } = await begin('alice');
        const altered = new URL(callback);
        mutate(altered);
        await check(raw(altered, { cookie: login }), 401);
        await check(raw(callback, { cookie: login }), 401);
      }
      await sign('unassigned', '', 403);
      console.log('OIDC issuer, audience, signature, expiry, nonce, groups, state, redirect and replay refusals passed');
      await browserLogin(origin, secrets);
      const first = await sign('alice');
      const active = await sign('alice', first);
      assert.ok(first !== active);
      await check(api('me', first), 401);
      const owner = await me(active);
      secrets.push(owner.csrf);
      const bob = await sign('bob');
      const admin = await sign('admin');
      const localToken = cookie(await check(passwordLogin(), 204), 'session');
      const others = await Promise.all([bob, admin, localToken].map(me));
      assert.equal(new Set([owner, ...others].map(x => x.user)).size, 4);
      for (const token of [active, bob, admin, localToken]) {
        const value = await (await check(api('capabilities', token), 200)).json();
        assert.deepEqual(value, { actions: [] });
        await check(api('capabilities?user=' + owner.user, token), 403);
        for (const route of ['conversations/' + owner.user, 'admin/policy', 'projects', 'temporary']) await check(api(route, token), 403);
      }
      await check(api('me', active + '; ' + bob), 401);
      await check(api('logout', active, { origin, 'x-csrf': others[0].csrf }, ''), 403);
      await check(api('logout', active, { origin: 'https://example.invalid', 'x-csrf': owner.csrf }, ''), 403);
      await check(api('logout', active, { origin, 'x-csrf': owner.csrf }, ''), 204);
      await check(api('me', active), 401);
      await check(passwordLogin(password, { 'x-login': '' }), 403);
      await check(passwordLogin(password, { origin: 'https://example.invalid' }), 403);
      await check(passwordLogin(password, { 'x-forwarded-host': 'localhost' }), 403);
      console.log('Distinct equal-email, local, tenant and admin identities, own access only, rotation and CSRF passed');
      const live = await sign('alice');
      const stream = await check(api('capabilities', live, { accept: 'text/event-stream' }), 200);
      const reader = stream.body.getReader();
      assert.match(new TextDecoder().decode((await reader.read()).value), /^event: capabilities\ndata: \{"actions":\[\]\}\n\n$/);
      const pending = await begin('alice');
      alice.groups = [];
      save();
      assert.equal((await reader.read()).done, true, 'revoked capability stream remained open');
      await check(raw(pending.callback, { cookie: pending.login }), 401);
      await check(api('me', live), 401);
      await sign('alice', '', 403);
      alice.groups = ['employees'];
      alice.disabled = local.disabled = true;
      save();
      await sign('alice', '', 403);
      await check(passwordLogin(), 401);
      await check(api('me', localToken), 401);
      alice.disabled = local.disabled = false;
      policy.local = false;
      save();
      await check(passwordLogin(), 403);
      const stale = await sign('alice');
      assert.ok((await me(stale)).user === owner.user);
      chmodSync(path, 0o644);
      await check(api('me', stale), 503);
      chmodSync(path, 0o600);
      await check(api('me', stale), 401);
      const auditToken = await sign('alice');
      renameSync(audit, audit + '.off');
      await check(api('me', auditToken), 503);
      renameSync(audit + '.off', audit);
      await check(api('me', auditToken), 401);
      const old = await sign('alice');
      writeFileSync(path, '{');
      await check(api('me', old), 503);
      policy.lifetimeSeconds = 1;
      policy.local = true;
      save();
      const short = cookie(await check(passwordLogin(), 204), 'session');
      await me(short);
      await new Promise(resolve => setTimeout(resolve, 1100));
      await check(api('me', short), 401);
      policy.lifetimeSeconds = 900;
      save();
      const attempts = await Promise.all(Array.from({ length: 12 }, () => passwordLogin('incorrect')));
      const failures = attempts.filter(r => r.status === 401).length;
      assert.ok(failures > 0 && failures <= 10 && attempts.every(r => [401, 429].includes(r.status)));
      for (let i = failures; i < 10; i++) await check(passwordLogin('incorrect'), 401);
      await check(passwordLogin(), 429);
      beforeRestart = await sign('alice');
      console.log('Live revocation, pending login cancellation, disablement, storage failure, expiry and throttling passed');
    });
    await run(async () => {
      await check(api('me', beforeRestart), 401);
      const current = await sign('alice');
      await me(current);
      await check(api('capabilities', current), 200);
    });
    env.DSH_ENTERPRISE_SHELL = '1';
    await run(() => shellLogin(origin, password));
    delete env.DSH_ENTERPRISE_SHELL;
    if (['api', 'shell', 'chat', 'admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
      const { exerciseApi } = await import('./product-api.mjs');
      const actions = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send'];
      for (const t of policy.tenants) {
        t.enabled = actions;
        t.roles[0].allow = actions;
      }
      save();
      env.DSH_ENTERPRISE_CHAT = join(home, 'chat');
      mkdirSync(env.DSH_ENTERPRISE_CHAT, { mode: 0o700 });
      const model = env.DSH_ENTERPRISE_TEST_MODEL;
      delete env.DSH_ENTERPRISE_TEST_MODEL;
      await run(async () => {
        const token = await sign('alice');
        assert.deepEqual(await (await check(api('capabilities', token), 200)).json(), { actions: [] });
        const response = await check(api('conversations', token, { origin, 'x-csrf': (await me(token)).csrf,
          'content-type': 'application/json' }, '{}'), 503);
        assert.deepEqual(await response.json(), { version: 1, code: 'runtime_unavailable', request: response.headers.get('x-request-id') });
      });
      env.DSH_ENTERPRISE_TEST_MODEL = model;
      const store = env.DSH_ENTERPRISE_CHAT;
      try {
        const localSession = async () => cookie(await check(passwordLogin(), 204), 'session');
        const registry = (id, restore) => {
          const db = new DatabaseSync(join(store, 'catalog.sqlite'), { readOnly: true });
          const { tenant, owner, session } = db.prepare('SELECT tenant,owner,session FROM conversations WHERE id=?').get(id);
          db.close();
          const binding = createHash('sha256').update(JSON.stringify([tenant, owner, session])).digest('hex');
          const path = '/state/dsh/storages/workspace.json';
          const held = path + '.held';
          fixtureState(store, binding, ['/usr/bin/mv', ...(restore ? [held, path] : [path, held])], true);
        };
        await exerciseApi({ run, sign, me, api, save, policy, env, origin: () => origin, audit, localSession, registry });
        await run(() => browserLogin(origin, secrets, true));
        if (['shell', 'chat', 'admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
          const { exerciseShell } = await import('./product-shell.mjs');
          env.DSH_ENTERPRISE_SHELL = '1';
          await run(async () => exerciseShell({ origin, browser: await launchBrowser(), store, password }));
          await run(() => verifyRevocation(origin, policy, save));
          delete env.DSH_ENTERPRISE_SHELL;
          await run(async () => {
            for (const path of ['/', '/stillroom.js', '/stillroom.css']) await check(raw(origin + path), 403);
            const token = await sign('alice');
            const list = await (await check(api('conversations', token), 200)).json();
            assert.ok(list.items.length > 0, 'shell rollback lost access to conversations');
            console.log('Shell disabled: assets refused and authenticated M33 catalog retained');
          });
        }
        if (['chat', 'admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
          const { exerciseHistory } = await import('./product-history.mjs');
          const { exerciseReconnect } = await import('./product-reconnect.mjs');
          const { exerciseRecovery } = await import('./product-recovery.mjs');
          const grant = permissions => {
            for (const t of policy.tenants) t.enabled = t.roles[0].allow = permissions;
            save();
          };
          grant([...actions, 'chat.search', 'chat.personal.update', 'chat.personal.delete']);
          const context = { run, sign, me, api, origin: () => origin, policy, save, audit };
          await exerciseHistory(context);
          env.DSH_ENTERPRISE_SHELL = '1';
          const browser = await launchBrowser();
          try {
            await run(() => exerciseReconnect({ browser, origin }));
            writeFileSync(join(rollback.profile, 'cordis.patch.yml'), readFileSync(join(profile, 'cordis.patch.yml')));
            await exerciseRecovery({ ...context, browser, store, rollback, fixtureState, env, profile, revertPolicy: () => grant(actions) });
          } finally { await browser.close(); }
        }
        if (['admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
          const { exerciseAdmin } = await import('./product-admin.mjs');
          env.DSH_ENTERPRISE_ADMIN = '1';
          const browser = await launchBrowser();
          try {
            await exerciseAdmin({ run, sign, me, api, origin: () => origin, policy, save, path, user, browser, password });
          } finally { await browser.close(); }
        }
        const sample = inspectStores(store, audit);
        if (['projects', 'temporary'].includes(process.env.STAGE)) {
          const { exerciseProjects } = await import('./product-projects.mjs');
          const browser = await launchBrowser();
          try {
            await exerciseProjects({ run, sign, me, api, origin: () => origin, policy, save, user, browser, password,
              passwordHash, env, store, fixtureState, audit });
          } finally { await browser.close(); }
        }
        if (process.env.STAGE === 'temporary') {
          const { exerciseTemporary } = await import('./product-temporary.mjs');
          const browser = await launchBrowser();
          try {
            await exerciseTemporary({ run, sign, me, api, origin: () => origin, policy, save, user, browser, password,
              passwordHash, env, store, fixtureState, audit, path, diagnostics: () => diagnostics });
          } finally { await browser.close(); }
        }
        if (['admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
          const { exerciseMigration } = await import('./product-migration.mjs');
          const offline = join(profile, 'node_modules/@duiba/dsh-web-enterprise/lib/offline.mjs');
          delete env.DSH_ENTERPRISE_ADMIN;
          delete env.DSH_ENTERPRISE_CHAT;
          delete env.DSH_ENTERPRISE_SHELL;
          await exerciseMigration({ offline, sample, password, passwordHash, authenticate: async (policyPath, bearer, subject, revoked = []) => {
            // Run only a copy: even the audit file must stay outside the sealed generation.
            writeFileSync(path, readFileSync(policyPath));
            await run(async () => {
              for (const prefix of ['dsh_session=', '__Host-session=']) await check(api('me', prefix + bearer), 401);
              const login = async username => api('local', '', { origin, 'x-login': 'local',
                'content-type': 'application/json' }, JSON.stringify({ username, password }));
              const alice = cookie(await check(login('alice'), 204), 'session');
              assert.equal((await me(alice)).user, createHash('sha256').update(JSON.stringify(['local', subject])).digest('base64url'));
              for (const name of ['disabled', 'bob', ...revoked]) await check(login(name), 401);
              assert.deepEqual(await (await check(api('capabilities', alice), 200)).json(), { actions: [] });
              if (process.env.REQUEST === 'release') {
                for (const route of ['/', '/api/remote.mux', '/api/session.export', '/api/v1/conversations',
                  '/api/v1/projects', '/api/v1/temporary']) await check(raw(origin + route, { cookie: alice }), 403);
              }
            });
          } });
        }
      } finally {
        for (const entry of readdirSync(store, { withFileTypes: true })) {
          if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)) {
            fixtureState(store, entry.name, ['/usr/bin/find', '/state', '-mindepth', '1', '-delete'], true);
          }
        }
      }
    }
    const log = readFileSync(audit, 'utf8');
    for (const value of secrets) assert.ok(value && !log.includes(value) && !diagnostics.includes(value), 'sensitive output');
    const rows = log.trim().split('\n').map(line => JSON.parse(line));
    for (const action of ['local', 'callback', 'logout', 'admission', 'me', 'capabilities', 'policy']) {
      assert.ok(rows.some(row => row.action === action), 'missing audit outcome: ' + action);
    }
    assert.ok(rows.some(row => row.action === 'callback' && row.status === 401 && !row.actor));
    assert.ok(rows.some(row => row.action === 'logout' && row.status === 204 && row.actor && row.tenant === 'north'));
    console.log('Direct TLS, fail-closed startup, one listener, restart invalidation and redacted audit passed');
  } finally { await provider.close(); }
}
