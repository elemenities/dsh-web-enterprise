// Staged beside the pinned runtime. No overlay, test plugin or inherited web profile.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { initProfile, resolveProfileDir } from '@deepseek-ai/dsh-app-boot';
import { parse as parseYaml } from 'yaml';
import { probe } from './product-probes.mjs';

const PLUGIN = '@duiba/dsh-web-enterprise';
const VERSION = '0.1.0-rc.6-m38.0';
const MEMBERS = ['cordis.patch.yml', 'lib/index.html', 'lib/index.js', 'lib/offline.mjs', 'lib/stillroom.css', 'lib/stillroom.js',
  'lib/worker.mjs', 'package.json'];
const ROWS = [
  { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } },
  { id: 'enterprise', name: PLUGIN },
];
const READY = /^dsh enterprise: (http:\/\/127\.0\.0\.1:\d+) sha256:([0-9a-f]{64})$/;

const { ROOT: root, CLI: cli } = process.env;
assert.ok(root && root.startsWith('/') && existsSync(root), 'ROOT must be an absolute existing path');
assert.equal(cli, join(root, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js'), 'CLI must be the pinned runtime launcher');
const artifacts = process.argv.slice(2).map(path => resolve(path));
assert.equal(artifacts.length, 2);
const read = file => JSON.parse(readFileSync(file));

function verifyLayout(artifact) {
  const dir = join(dirname(artifact), 'package');
  const [receipt] = read(join(dirname(artifact), 'pack.json'));
  assert.equal(join(dirname(artifact), receipt.filename), artifact);
  assert.deepEqual(receipt.files.map(file => file.path).sort(), MEMBERS);
  const manifest = read(join(dir, 'package.json'));
  assert.equal(manifest.name, PLUGIN);
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.private, true);
  assert.equal(manifest.type, 'module');
  assert.deepEqual(manifest.exports, {
    '.': './lib/index.js', './package.json': './package.json', './cordis.patch.yml': './cordis.patch.yml',
  });
  assert.equal(manifest.engines.dsh, '0.3.0-rc.1');
  assert.deepEqual(manifest.peerDependencies, {
    '@deepseek-ai/cordis': '4.2.0', '@deepseek-ai/dsh-app-boot': '0.3.0-rc.1',
    '@deepseek-ai/dsh-client-connection': '0.3.0-rc.1', '@deepseek-ai/dsh-typert-protocol': '0.3.0-rc.1',
    '@deepseek-ai/dsh-cmdline': '0.3.0-rc.1', '@deepseek-ai/dsh-host-webserver': '0.3.0-rc.1',
    '@deepseek-ai/dsh-llm': '0.3.0-rc.1', '@deepseek-ai/dsh-session': '0.3.0-rc.1',
    '@deepseek-ai/dsh-tools': '0.3.0-rc.1', '@deepseek-ai/dsh-workspace': '0.3.0-rc.1',
  });
  return dir;
}

function checkInstalled(profile, dir, members = MEMBERS) {
  const modules = join(profile, 'node_modules');
  const installed = join(modules, PLUGIN);
  for (const file of members) {
    const path = join(installed, file);
    assert.equal(realpathSync(path), path, `linked file: ${file}`);
    assert.ok(readFileSync(path).equals(readFileSync(join(dir, file))), `installed bytes differ: ${file}`);
  }
  const manifest = read(join(installed, 'package.json'));
  for (const [name, version] of Object.entries(manifest.peerDependencies)) {
    for (const folder of [modules, join(installed, 'node_modules')]) {
      assert.ok(!existsSync(join(folder, name)), `shadowed peer ${name}`);
    }
    const target = join(root, 'runtime/node_modules', name);
    assert.equal(realpathSync(target), target, `unpinned runtime copy of ${name}`);
    assert.equal(read(join(target, 'package.json')).version, version, name);
  }
  return createHash('sha256').update(readFileSync(join(installed, 'lib/index.js'))).digest('hex');
}

async function boot(home, digest) {
  const child = spawn(process.execPath, [cli, '--profile', 'enterprise'], {
    cwd: home, env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  let fatal = false;
  child.stderr.on('data', data => { if (/fatal|unhandled/i.test(data)) fatal = true; });
  let timer;
  try {
    const ready = new Promise((resolve, reject) => {
      lines.on('line', line => {
        const match = READY.exec(line);
        if (match) resolve(match);
      });
      timer = setTimeout(() => reject(new Error('enterprise startup timeout')), 30_000);
    });
    const [, origin, actual] = await Promise.race([ready, closed.then(([code]) => {
      throw new Error(`enterprise exited before ready: ${code}`);
    })]);
    assert.equal(actual, digest, 'unexpected installed build');
    await probe(origin, child.pid);
  } finally {
    clearTimeout(timer);
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 8000);
    try { assert.equal((await closed)[0], 0, 'unclean enterprise shutdown'); }
    finally { clearTimeout(force); }
  }
  assert.ok(!fatal, 'fatal host diagnostics');
}

for (const [index, artifact] of artifacts.entries()) {
  const dir = verifyLayout(artifact);
  const home = mkdtempSync(join(root, 'work/enterprise-'));
  const profile = resolveProfileDir('enterprise', home);
  // Public initializer, empty bundle list: the enterprise profile is exactly
  // the plugin's own patch layer, never a base or web bundle.
  const template = read(join(root, 'runtime/profile.json'));
  assert.deepEqual(template.dsh.profile.bundles, []);
  initProfile(profile, template.dsh.profile.bundles);
  assert.deepEqual(read(join(profile, 'package.json')), template, 'initialized profile differs from the seed');
  const run = (args, timeout = 180_000) => execFileSync(process.execPath, [cli, ...args], {
    cwd: home, env: { ...process.env, DSH_HOME: home }, stdio: 'pipe', timeout,
  });
  assert.equal(run(['--version']).toString().trim(), '0.3.0-rc.1');
  run(['plugin', '--profile', 'enterprise', 'add', `file:${artifact}`]);
  const manifest = read(join(profile, 'package.json'));
  assert.deepEqual(manifest.dsh.profile.bundles, [PLUGIN]);
  assert.deepEqual(Object.keys(manifest.dependencies), [PLUGIN]);
  const digest = checkInstalled(profile, dir);
  assert.ok(!existsSync(resolveProfileDir('web', home)), 'default web profile was created');

  const dump = run(['--profile', 'enterprise', '--dump-config'], 60_000).toString();
  // Pinned yaml parses the boot-free composition; exact rows, exact order.
  const composed = parseYaml(dump);
  assert.ok(Array.isArray(composed), 'composed root must be an entry list');
  assert.deepEqual(composed, ROWS, 'effective rows differ from the frozen two-row contract');

  // An additional, even empty, command-line layer is not the reviewed profile.
  assert.throws(() => run(['--profile', 'enterprise', '--patch', join(profile, 'cordis.patch.yml')], 15_000),
    error => error.status === 1 && /requires the standalone enterprise profile/.test(error.stderr.toString()));
  await boot(home, digest);
  await boot(home, digest);
  assert.ok(!existsSync(resolveProfileDir('web', home)), 'boot changed default web profile');
  console.log(`artifact ${index + 1}: installed, composed, booted and restarted cleanly (sha256 ${digest})`);
  if (index === 0 && process.env.STAGE !== 'build') {
    const { exercise } = await import('./product-identity.mjs');
    let rollback;
    if (['chat', 'admin', 'projects', 'temporary'].includes(process.env.STAGE)) {
      const previous = mkdtempSync(join(root, 'work/prior-'));
      const oldProfile = resolveProfileDir('enterprise', previous);
      initProfile(oldProfile, []);
      const [receipt] = read('m34/pack.json');
      const archive = resolve('m34', receipt.filename);
      execFileSync(process.execPath, [cli, 'plugin', '--profile', 'enterprise', 'add', `file:${archive}`], {
        cwd: previous, env: { ...process.env, DSH_HOME: previous }, stdio: 'pipe', timeout: 180_000,
      });
      rollback = { home: previous, profile: oldProfile, digest: checkInstalled(oldProfile, resolve('m34/package'),
        MEMBERS.filter(file => file !== 'lib/offline.mjs')) };
    }
    await exercise({ home, profile, digest, rollback });
  }
}
