import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import versions from '../compatibility/supported-versions.json' with { type: 'json' };

const pins = versions.productBuild;
const repo = resolve(import.meta.dirname, '..');
const runtime = join(process.env.ROOT, 'runtime');
assert.equal(process.cwd(), runtime);
const inputs = {
  'package.json': 'packages/build/package.json',
  'package-lock.json': 'packages/build/package-lock.json',
  'tsconfig.json': 'packages/build/tsconfig.json',
  'build.mjs': 'packages/build/build.mjs',
  'index.ts': 'plugins/server/enterprise.ts',
  'enterprise/package.json': 'packages/enterprise/package.json',
  'enterprise/cordis.patch.yml': 'packages/enterprise/cordis.patch.yml',
  'profile.json': 'profiles/enterprise/package.json',
};

// Include untracked inputs in the inventory: git diff alone misses newly
// added sources. Before a milestone commit, only the exact pinned export
// is eligible. Never compile a directory glob or an incidental extra file.
const paths = ['packages/build', 'packages/enterprise', 'plugins/server', 'profiles/enterprise'];
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...paths],
  { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
assert.deepEqual(files.sort(), Object.values(inputs).sort(), 'unexpected product source inventory');

function verify(source) {
  const hash = createHash('sha256');
  for (const file of Object.keys(inputs)) {
    const bytes = readFileSync(join(source, file));
    if (file === 'package-lock.json') assert.equal(createHash('sha256').update(bytes).digest('hex'), pins.buildLockSha256);
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  assert.equal(hash.digest('hex'), pins.sourceSha256, 'product input drift');
}

for (const id of ['a', 'b']) {
  const dir = join(runtime, id);
  const cwd = join(dir, 'source');
  const output = join(dir, 'package');
  mkdirSync(dir);
  mkdirSync(cwd);
  mkdirSync(join(cwd, 'enterprise'));
  for (const [target, path] of Object.entries(inputs)) {
    const src = join(repo, path);
    assert.equal(realpathSync(src), src, `linked source: ${path}`);
    writeFileSync(join(cwd, target), readFileSync(src), { flag: 'wx' });
  }
  verify(cwd);
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit' });
  execFileSync('npm', ['run', 'build', '--', output], { cwd, stdio: 'inherit' });
  const pack = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', dir], { cwd: output });
  const [receipt] = JSON.parse(pack);
  assert.equal(receipt.id, pins.package);
  const hash = createHash('sha512').update(readFileSync(join(dir, receipt.filename)));
  assert.equal(receipt.integrity, `sha512-${hash.digest('base64')}`);
  assert.equal(receipt.integrity, pins.packedPluginIntegrity, 'unexpected packaged product');
  writeFileSync(join(dir, 'pack.json'), pack);
  console.log(`${id}: ${receipt.id} ${receipt.integrity}`);
  if (id === 'a') {
    writeFileSync('profile.json', readFileSync(join(cwd, 'profile.json')), { flag: 'wx' });
    assert.throws(() => execFileSync(process.execPath, ['build.mjs', output], { cwd, stdio: 'pipe' }), /EEXIST/);
    appendFileSync(join(cwd, 'index.ts'), '\n// drift\n');
    assert.throws(() => verify(cwd), /product input drift/);
    console.log('Refused existing output and drifted source');
  }
}
