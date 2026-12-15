import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { ROOT: root, CLI: cli } = process.env;
assert.equal(cli, join(root, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js'));
const work = mkdtempSync(join(root, 'work/enterprise-'));
const home = join(work, 'dsh');
const profile = join(home, 'profiles/enterprise');
const modules = join(profile, 'node_modules');
const runtime = join(root, 'runtime/node_modules');
const plugin = '@duiba/dsh-web-enterprise';
const fixture = join(root, 'runtime/profile-fixture.mjs');
copyFileSync(join(import.meta.dirname, 'profile-fixture.mjs'), fixture);
const env = { ...process.env, DSH_HOME: home };
const password = () => randomBytes(24).toString('hex');
const admin = { username: 'admin', password: password() };
const owner = { username: 'probe', displayName: 'Synthetic owner', password: password() };
const read = file => JSON.parse(readFileSync(file));
const template = read(join(import.meta.dirname, 'profile/package.json'));
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { env, cwd: work, stdio: 'pipe', timeout: 60000 });
assert.equal(run('--version').toString().trim(), '0.3.0-rc.1');
const artifacts = process.argv.slice(2).map(path => resolve(path));
assert.equal(artifacts.length, 3);
function install(archive) {
  // --from-default-profile REPLACES existing profiles. This fixture only ever
  // initializes an absent directory in its own private home.
  assert.ok(!existsSync(profile));
  run('--profile', 'enterprise', '--from-default-profile', 'web', '--dump-config');
  assert.deepEqual(read(join(profile, 'package.json')), template);
  run('plugin', '--profile', 'enterprise', 'add', `file:${archive}`);
  const manifest = read(join(profile, 'package.json'));
  assert.deepEqual(manifest.dsh.profile.bundles, [...template.dsh.profile.bundles, plugin]);
  const installed = join(modules, plugin);
  assert.equal(realpathSync(installed), installed, 'unexpected link to a checkout');
  const metadata = read(join(installed, 'package.json'));
  for (const name of Object.keys(metadata.peerDependencies)) {
    for (const folder of [modules, join(installed, 'node_modules')]) {
      assert.ok(!existsSync(join(folder, name)), `shadowed peer ${name}`);
    }
    const target = join(runtime, name);
    assert.equal(realpathSync(target), target);
    const pinned = read(join(target, 'package.json'));
    assert.equal(pinned.name, name);
    assert.equal(pinned.version, ({ '@deepseek-ai/cordis': '4.2.0', '@deepseek-ai/cordis-plugin-loader': '1.2.0',
      '@deepseek-ai/schemastery': '3.20.0' })[name] ?? '0.3.0-rc.1');
  }
  for (const name of Object.keys(metadata.dependencies)) assert.ok(lstatSync(join(modules, name)).isDirectory());
  const receipt = read(join(archive, '..', 'pack.json'))[0];
  for (const { path } of receipt.files) {
    const file = join(installed, path);
    assert.equal(realpathSync(file), file);
    assert.ok(readFileSync(file).equals(readFileSync(join(archive, '..', 'package', path))), path);
  }
  // Freeze the reviewed installation after the installer has finished. The
  // running profile must not require package, lock or plugin mutations.
  execFileSync('chmod', ['-R', 'a-w', installed, join(profile, 'package.json'), join(profile, 'pnpm-lock.yaml')]);
  console.log(`enterprise: ${Object.keys(metadata.peerDependencies).length} peers, installed bytes match ${receipt.integrity}`);
}

async function boot(missing, exercise) {
  const overlay = join(work, 'overlay.json');
  const expectAuth = missing !== 'auth-local' && missing !== 'storage-domain';
  const entries = [{ insert: [{ id: 'enterprise-observer', name: pathToFileURL(fixture).href, config: { expectAuth } }] }];
  if (missing) entries.unshift({ id: missing, disabled: true });
  writeFileSync(overlay, JSON.stringify(entries));
  const child = spawn(process.execPath, [cli, '--profile', 'enterprise', '--patch', overlay, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    env: { ...env, DSH_BOOTSTRAP_ADMIN_PASSWORD: admin.password }, cwd: work, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let failed = false;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    if (data.includes(admin.password) || data.includes(owner.password)) failed = true;
  });
  const closed = once(child, 'close');
  const wait = async phase => {
    const signal = AbortSignal.timeout(30000);
    const event = once(child, 'message', { signal });
    if (phase !== 'ready') child.send(phase);
    const [state] = await Promise.race([event, closed.then(() => { throw new Error(`startup exited: ${missing ?? 'complete'}`); })]);
    assert.equal(state.phase, phase);
    assert.match(state.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.deepEqual(state.rows, ['connection-enterprise', 'auth-local', 'api-enterprise-remotes', 'ui-enterprise', 'session-access']
      .map(name => `${plugin}/host/${name}.js`).concat(plugin));
    assert.equal(state.storage, missing !== 'storage-domain');
    const access = expectAuth && missing !== 'session-access' && phase !== 'off';
    assert.deepEqual(state.providers, ['connection', ...(expectAuth ? ['auth', 'authDirectory'] : []), ...(access ? ['sessionAccess'] : [])]);
    return state.origin;
  };
  try {
    const origin = await wait('ready');
    const post = (method, data, cookie) => fetch(`${origin}/api/${method}`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), body: JSON.stringify(data),
      headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
    });
    const login = async account => {
      const res = await post('auth/login', account);
      assert.equal(res.status, 200, 'login');
      const { principal } = await res.json();
      assert.equal(principal.username, account.username);
      return { id: principal.userId, cookie: res.headers.get('set-cookie').split(';')[0] };
    };
    const call = (user, method, args) => post(method, { type: 'client-request', rpcId: randomUUID(), method, payload: { args } }, user.cookie);
    const rpc = async (user, method, args = {}) => {
      const res = await call(user, method, args);
      assert.equal(res.status, 200, method);
      const value = await res.json();
      assert.ok(value.result.ok, method);
      return value.result.value;
    };
    const denied = async user => {
      const res = await call(user, 'session/list', { _request: {} });
      const expected = missing === 'auth-local' || missing === 'storage-domain' ? 401 : 503;
      assert.equal(res.status, expected, `missing ${missing ?? 'reloaded access'}`);
      assert.ok(!(await res.text()).includes('"result"'));
    };
    await exercise({ login, rpc, wait, denied });
    assert.ok(!failed, 'credential in Host logs');
  } finally {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 8000);
    try { assert.equal((await closed)[0], 0, 'profile did not shut down cleanly'); }
    finally { clearTimeout(force); }
  }
}

const snapshots = [], groups = [], sessions = [];
let identity;
async function checkData({ login, rpc, wait, denied }, stage) {
  if (stage === 0) await rpc(await login(admin), 'authAdmin/createUser', { ...owner, roles: ['member'] });
  const user = await login({ username: owner.username, password: owner.password });
  if (!identity) identity = user;
  assert.equal(user.id, identity.id);
  const list = async () => (await rpc(user, 'session/list', { _request: {} })).items.map(row => row.sessionId).sort();
  assert.deepEqual(await list(), sessions.toSorted());
  if (stage < 3) {
    const { groupId } = await rpc(user, 'authGroups/createGroup', { name: `stage-${stage}` });
    groups.push(groupId);
    const path = join(work, `group-${stage}`);
    mkdirSync(path);
    await rpc(user, 'sessionAccessRemote/beginWorkspaceCreation', { scopeId: groupId });
    const { workspace } = await rpc(user, 'workspace/create', { request: { path } });
    const sessionId = randomUUID();
    await rpc(user, 'session/create', { request: { workspaceId: workspace.workspaceId, sessionId } });
    sessions.push(sessionId);
  }
  if (stage === 1) {
    await wait('off');
    await denied(user);
    await wait('on');
  }
  const actual = await rpc(user, 'sessionAccessRemote/workspaceCreationScopes');
  for (const id of groups) assert.ok(actual.some(scope => scope.scopeId === id && !scope.readOnly));
  assert.deepEqual(await list(), sessions.toSorted());
}
for (const [index, file] of artifacts.entries()) {
  install(file);
  await boot(null, api => checkData(api, index));
  if (index === 2) {
    for (const id of ['auth-local', 'session-access', 'storage-domain']) {
      await boot(id, async ({ denied, login }) => denied(id === 'session-access' ? await login(admin) : identity));
      console.log(`${id}: absent at startup, protected request refused`);
    }
  }
  for (const { path } of read(join(file, '..', 'pack.json'))[0].files) {
    assert.ok(readFileSync(join(modules, plugin, path)).equals(readFileSync(join(file, '..', 'package', path))), path);
  }
  const snapshot = join(work, `installed-${index}`);
  renameSync(profile, snapshot);
  snapshots.push(snapshot);
}
// Switch only the installed profile. Never restore or replace domain data.
renameSync(snapshots[0], profile);
await boot(null, api => checkData(api, 3));
console.log('Rollback: reference profile recovered the same owner and all three groups, workspaces and sessions');
