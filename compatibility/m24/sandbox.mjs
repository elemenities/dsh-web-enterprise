import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import versions from '../supported-versions.json' with { type: 'json' };
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const image = versions.privateExecutionExperiment.image;
assert.match(image, /^ubuntu@sha256:[a-f0-9]{64}$/);
const endpoint = ['--host', 'unix:///var/run/docker.sock'];
const docker = (...args) => execFileSync('docker', [...endpoint, ...args], {
  encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
}).trim();
const mount = (source, target, mode = 'readonly') => ['--mount', `type=bind,src=${source},dst=${target},${mode}`];
const root = realpathSync(process.env.M24_ROOT);
const work = join(root, 'work');
function privateDirectory(path) {
  return path.startsWith(work + '/') && realpathSync(path) === path && lstatSync(path).isDirectory();
}
const limit = 30000;
// The pinned Linux x64 worker driver. Its runtime libraries are bind-mounted
// read-only from the verified host; no unpinned local image is trusted here.
// A different worker platform needs its own qualified driver, never this file.
const node = [
  ...mount(process.execPath, '/usr/bin/node'),
  ...mount('/lib/x86_64-linux-gnu/libatomic.so.1', '/usr/lib/x86_64-linux-gnu/libatomic.so.1'),
];
const processBirth = pid => {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
};
const restricted = uid => ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
  '--cpus=1', '--memory=768m', '--memory-swap=768m', '--pids-limit=80', '--user', `${uid}:${uid}`];

// Development driver. No daemon access, launch options, mount sources, host
// paths or native identifiers are accepted from a browser or an RPC payload.
export function sandbox(t, { sdk = false, uid = 41001, session = randomUUID(), managed = false, temporary = false, restored } = {}) {
  assert.ok(!temporary || (!sdk && !managed));
  assert.ok([41001, 41002].includes(uid));
  assert.match(session, /^[0-9a-f-]{36}$/);
  const base = mkdtempSync(join(root, 'work/probe-'));
  const store = restored?.store ?? randomUUID();
  const state = join(base, 'state');
  const code = join(base, 'probe');
  let marker;
  if (restored) {
    // Only a verified, stopped fixture generation. Never mount the backup.
    assert.ok(!temporary && !sdk && privateDirectory(restored.dir));
    cpSync(restored.dir, state, { recursive: true, force: false, errorOnExist: true });
    marker = readFileSync(join(state, 'work/marker'), 'utf8');
    execFileSync('setfacl', ['-R', '-m', `u:${uid}:rwX`, state]);
  } else if (!temporary) {
    for (const path of [state, join(state, 'work')]) {
      mkdirSync(path, { mode: 0o700 });
      execFileSync('setfacl', ['-m', `u:${uid}:rwx`, path]);
    }
    marker = randomUUID();
    writeFileSync(join(state, 'work/marker'), marker);
    execFileSync('setfacl', ['-m', `u:${uid}:r`, join(state, 'work/marker')]);
  }
  mkdirSync(code);
  for (const file of sdk ? ['fixture.mjs'] : ['fixture.mjs', 'worker.mjs', 'service.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(code, file));
  }
  if (!sdk) copyFileSync(join(import.meta.dirname, '../m26/standard.mjs'), join(code, 'standard.mjs'));
  const plugin = name => ({ id: `m24-${name}`, name: `file:///opt/runtime/probe/${name}.mjs` });
  const patch = [
    { id: 'agent-preset-registry', config: { default: 'chat' } },
    ...temporary ? [
      { id: 'session-query-sqlite', config: { openAt: 'never', path: ':memory:' } },
      { id: 'preset-chat', config: { id: 'chat', order: 2, plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a chat assistant.', complete: true, includeRuntimeContext: false } },
      ] } },
    ] : [],
    // Keep the supported Standard mount, not its default shell, instructions,
    // workflow or delegation bundles. The worker contributes one scoped tool.
    ...sdk ? [] : [{ id: 'preset-standard', config: { id: 'standard', order: 1, plugins: [
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a notes assistant.' } },
    ] } }],
    ...['hmr', 'mcp-manager', 'session-log-deepseek', 'plugin-package-inventory-deepseek', 'session-telemetry-otel', 'otel',
      'command-feedback', 'creation-recommendations', 'plugin-recommendations', ...sdk ? [] : ['sdk-jsonrpc-server']]
      .map(id => ({ id, disabled: true })),
    { insert: [plugin('fixture'), ...sdk ? [] : [plugin('worker')]] },
  ];
  writeFileSync(join(code, 'patch.json'), JSON.stringify(patch));
  execFileSync('chmod', ['-R', 'a+rX', code]);
  const storage = temporary ? [
    '--tmpfs', `/state:rw,noexec,nosuid,nodev,size=64m,mode=0700,uid=${uid},gid=${uid}`,
    '--log-driver', 'none', '--ulimit', 'core=0:0',
  ] : mount(state, '/state', 'readonly=false');
  let running;
  t.after(async () => {
    if (temporary) {
      if (running?.ready) await running.kill();
      rmSync(base, { recursive: true, force: true });
      return;
    }
    await running?.stop();
    // Only the fixture uid can remove private directories that it created.
    // The sole writable bind is the fresh scratch area, never the checkout.
    docker('run', '--rm', ...restricted(uid), ...storage, image, '/usr/bin/find', '/state', '-mindepth', '1', '-delete');
    rmSync(base, { recursive: true });
  });

  // The source is mounted read-only. No tar extraction, symlink traversal,
  // ownership changes, or host writes chosen by a native session or filename.
  function snapshot(destination) {
    assert.ok(!running && !temporary);
    assert.ok(privateDirectory(destination));
    assert.deepEqual(readdirSync(destination), []);
    const rows = JSON.parse(docker('run', '--rm', ...restricted(uid), ...node,
      ...mount(state, '/state'), '--workdir', '/state', image, '/usr/bin/node', '-e', `
        const fs = require('node:fs');
        const rows = fs.readdirSync('.', {recursive:true}).map(path => {
          const stat = fs.lstatSync(path);
          if (stat.isDirectory()) return [path, null];
          if (!stat.isFile()) throw new Error('unexpected entry');
          return [path, fs.readFileSync(path, 'base64')];
        });
        console.log(JSON.stringify(rows));
      `));
    for (const [path, bytes] of rows) {
      assert.ok(path.split('/').every(part => part && part !== '.' && part !== '..'));
      const target = join(destination, path);
      mkdirSync(bytes === null ? target : dirname(target), { recursive: true, mode: 0o700 });
      if (bytes !== null) writeFileSync(target, Buffer.from(bytes, 'base64'), { flag: 'wx', mode: 0o600 });
    }
  }

  // A missing/uninitialized registry can bootstrap a workspace from a cwd
  // even when no one registered it. Refuse BEFORE DSH can inspect the store.
  function preflight(workspace) {
    const result = docker('run', '--rm', ...restricted(uid), ...node, ...mount(state, '/state'),
      image, '/usr/bin/node', '-e', `
        const fs = require('node:fs');
        const path = '/state/dsh/storages/workspace.json';
        const expected = process.argv[1];
        if (!fs.existsSync('/state/dsh')) {
          if (expected !== 'personal' && expected !== 'new') console.log('missing');
          process.exit(0);
        }
        if (!fs.existsSync(path)) {
          console.log('missing');
          process.exit(0);
        }
        const {unit, global: state, tables} = JSON.parse(fs.readFileSync(path));
        const ids = ['personal', 'new', 'retired'].includes(expected) ? [] : [expected];
        if (unit.name !== 'workspace' || unit.version !== 2 || state.initialized !== true ||
            state.pendingMutation || JSON.stringify(state.workspaceIds) !== JSON.stringify(ids) ||
            JSON.stringify(Object.keys(tables.workspaces)) !== JSON.stringify(ids) ||
            (ids.length && tables.workspaces[expected].path !== '/state/work')) console.log('untrusted');
      `, workspace);
    if (result) throw new Error('workspace registry unavailable');
  }

  // Offline fault injection on this fixture only; no history is deleted.
  function detachRegistry() {
    assert.ok(!running && !temporary);
    const file = '/state/dsh/storages/workspace.json';
    const move = (from, to) => docker('run', '--rm', ...restricted(uid), ...storage, image, '/usr/bin/mv', from, to);
    move(file, file + '.held');
    return () => move(file + '.held', file);
  }

  const initial = session;
  async function launch({ session = initial, mode = 'chat', workspace = 'personal', manage = false } = {}) {
    if (running) throw new Error('worker already active');
    assert.match(session, /^[0-9a-f-]{36}$/);
    assert.ok(mode === 'chat' || mode === 'standard');
    assert.ok(managed ? /^(?:new|retired|[0-9a-f-]{36})$/.test(workspace) : workspace === 'personal' && session === initial && !manage);
    if (temporary) assert.equal(mode, 'chat');
    else preflight(workspace);
    const name = 'm24-' + randomUUID();
    const key = join(base, name);
    const capability = randomBytes(32).toString('hex');
    if (!sdk) {
      writeFileSync(key, capability, { mode: 0o400, flag: 'wx' });
      execFileSync('setfacl', ['-m', `u:${uid}:r`, key]);
    }
    const args = ['run', '--name', name, '--init', '--interactive', '--rm', ...restricted(uid), ...storage,
      ...mount(code, '/opt/runtime/probe'), ...mount(join(root, 'runtime/node_modules'), '/opt/runtime/node_modules'),
      ...node, ...sdk ? [] : mount(key, '/run/m24'),
      '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=64m', '--workdir', temporary ? '/state' : '/state/work',
      '-e', 'HOME=/state', '-e', 'DSH_HOME=/state/dsh', '-e', 'DSH_AGENTS_HOME=/state/agents', '-e', 'DSH_PERMISSION_MODE=read-only',
      '-e', 'NARB_DISABLE_NATIVE_CACHE=1', '-e', 'DSH_TELEMETRY_DISABLED=1', '-e', `M24_SESSION=${session}`,
      '-e', `M26_MODE=${mode}`, '-e', `M26_WORKSPACE=${workspace}`, '-e', `M26_MANAGE=${Number(manage)}`,
      ...temporary ? ['-e', 'M27_TEMPORARY=1', '-e', 'DSH_TELEMETRY_MODE=DISABLED'] : [], image,
      // The container's own watchdog survives loss of the controller/stdio.
      ...temporary ? ['/usr/bin/timeout', '-s', 'KILL', '30s'] : [],
      '/usr/bin/node', '/opt/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'sdk-preset',
      '--patch', '/opt/runtime/probe/patch.json'];
    const child = spawn('docker', [...endpoint, ...args], {
      stdio: 'pipe', env: { PATH: process.env.PATH, HOME: join(root, 'home'), M24_CONTROL_MARKER: randomUUID() },
    });
    const closed = once(child, 'close');
    const observations = [], notifications = [], pending = new Map(), listeners = new Set();
    const ready = Promise.withResolvers();
    let active = true, next = 0, diagnostic = '', delta;
    const abort = error => {
      active = false;
      if (!sdk) ready.reject(error);
      delta?.reject(error);
      for (const { reject } of pending.values()) reject(error);
      pending.clear();
    };
    const timeout = setTimeout(() => {
      abort(new Error('worker exceeded lifetime'));
      if (child.exitCode === null) docker('rm', '-f', name);
    }, limit);
    closed.then(() => {
      clearTimeout(timeout);
      running = undefined;
      abort(new Error(`worker exited: ${diagnostic}`));
    });
    child.stdin.on('error', () => abort(new Error('worker disconnected')));
    createInterface({ input: child.stderr }).on('line', line => {
      if (line.startsWith('M24 ')) observations.push(JSON.parse(line.slice(4)));
      else if (!temporary && /error|failed|denied|refused|unexpected/i.test(line)) diagnostic = (diagnostic + line + '\n').slice(0, 1000);
    });
    createInterface({ input: child.stdout }).on('line', line => {
      let frame;
      try { frame = JSON.parse(line); } catch { return abort(new Error('invalid worker frame')); }
      if (frame.method === 'ready' && frame.params.sessionId === session) return ready.resolve();
      if (frame.method) {
        if (!temporary) notifications.push(frame);
        for (const listener of listeners) listener(frame);
        if (frame.method === 'delta') {
          delta?.resolve(frame.params);
          delta = undefined;
        }
        return;
      }
      const request = pending.get(frame.id);
      if (!request) return abort(new Error('unknown response id'));
      pending.delete(frame.id);
      if (frame.error) request.reject(new Error(frame.error.message));
      else request.resolve(frame.result);
    });
    function call(method, params = {}, proof = capability) {
      if (!active) return Promise.reject(new Error('not ready'));
      const id = ++next;
      const request = Promise.withResolvers();
      pending.set(id, request);
      const auth = sdk ? { jsonrpc: '2.0' } : { session, capability: proof };
      child.stdin.write(JSON.stringify({ ...auth, id, method, params }) + '\n');
      return request.promise;
    }
    async function stop() {
      if (child.exitCode === null) child.stdin.end();
      const [code] = await closed;
      assert.equal(code, 0, `unclean worker exit: ${diagnostic}`);
    }
    const pids = new Map();
    function audit() {
      const live = docker('ps', '-aq', '--filter', `name=^/${name}$`) !== '';
      if (!live) {
        const survivors = [...pids].filter(([pid, birth]) => birth && birth === processBirth(pid));
        return { live, children: survivors.length };
      }
      const mounts = JSON.parse(docker('inspect', '--format', '{{json .Mounts}}', name))
        .map(entry => ({ target: entry.Destination, writable: entry.RW }));
      const processes = docker('top', name, '-eo', 'pid').split('\n').slice(1).map(line => Number(line.trim()));
      for (const pid of processes) pids.set(pid, processBirth(pid));
      if (temporary) {
        const config = JSON.parse(docker('inspect', '--format', '{{json .HostConfig}}', name));
        return { live, children: processes.length, mounts, isolation: observations.find(row => row.kind === 'isolation'),
          tmpfs: Object.keys(config.Tmpfs), log: config.LogConfig.Type, core: config.Ulimits.find(row => row.Name === 'core')?.Hard,
          readOnly: config.ReadonlyRootfs, network: config.NetworkMode, autoRemove: config.AutoRemove };
      }
      const observed = docker('exec', name, '/usr/bin/cat', '/state/work/marker');
      assert.equal(observed, marker);
      return { live, children: processes.length, mounts, marker: observed,
        isolation: observations.find(row => row.kind === 'isolation') };
    }
    running = { call, notifications, observations, stop, closed, name, audit, session, store,
      get ready() { return active; },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      nextDelta() {
        delta ??= Promise.withResolvers();
        return delta.promise;
      },
      async kill() { docker('kill', name); await closed; },
    };
    if (!sdk) {
      await ready.promise;
      rmSync(key);
      await running.call('stat');
    }
    return running;
  }
  return { launch, session, store, snapshot, detachRegistry, ...(temporary && { scratch: base }) };
}
