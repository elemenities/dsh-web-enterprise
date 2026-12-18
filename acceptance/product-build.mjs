import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import versions from '../compatibility/supported-versions.json' with { type: 'json' };

const repo = resolve(import.meta.dirname, '..');
const runtime = join(process.env.ROOT, 'runtime');
assert.equal(process.cwd(), runtime);
const inputs = {
  'package.json': 'packages/build/package.json',
  'package-lock.json': 'packages/build/package-lock.json',
  'tsconfig.json': 'packages/build/tsconfig.json',
  'build.mjs': 'packages/build/build.mjs',
  'packages/contracts/identity.ts': 'packages/contracts/identity.ts',
  'packages/contracts/chat.ts': 'packages/contracts/chat.ts',
  'packages/contracts/admin.ts': 'packages/contracts/admin.ts',
  'packages/contracts/projects.ts': 'packages/contracts/projects.ts',
  'packages/dsh-compat/standard.ts': 'packages/dsh-compat/standard.ts',
  'plugins/server/conversation/projects.ts': 'plugins/server/conversation/projects.ts',
  'plugins/server/conversation/work.ts': 'plugins/server/conversation/work.ts',
  'plugins/client/shell/projects.ts': 'plugins/client/shell/projects.ts',
  'plugins/client/shell/projects.css': 'plugins/client/shell/projects.css',
  'packages/contracts/temporary.ts': 'packages/contracts/temporary.ts',
  'plugins/server/conversation/temporary.ts': 'plugins/server/conversation/temporary.ts',
  'plugins/client/shell/temporary.ts': 'plugins/client/shell/temporary.ts',
  'plugins/client/shell/temporary.css': 'plugins/client/shell/temporary.css',
  'packages/migration/offline.mjs': 'packages/migration/offline.mjs',
  'plugins/server/rbac/admin.ts': 'plugins/server/rbac/admin.ts',
  'plugins/client/shell/admin.ts': 'plugins/client/shell/admin.ts',
  'plugins/client/shell/admin.css': 'plugins/client/shell/admin.css',
  'packages/dsh-compat/broker.ts': 'packages/dsh-compat/broker.ts',
  'packages/dsh-compat/isolation.ts': 'packages/dsh-compat/isolation.ts',
  'packages/dsh-compat/projection.ts': 'packages/dsh-compat/projection.ts',
  'packages/dsh-compat/worker.ts': 'packages/dsh-compat/worker.ts',
  'plugins/server/conversation/chat.ts': 'plugins/server/conversation/chat.ts',
  'plugins/server/conversation/history.ts': 'plugins/server/conversation/history.ts',
  'plugins/server/http/api.ts': 'plugins/server/http/api.ts',
  'plugins/server/http/shell.ts': 'plugins/server/http/shell.ts',
  'plugins/client/shell/index.html': 'plugins/client/shell/index.html',
  'plugins/client/shell/style.css': 'plugins/client/shell/style.css',
  'plugins/client/shell/app.ts': 'plugins/client/shell/app.ts',
  'plugins/client/shell/chat.ts': 'plugins/client/shell/chat.ts',
  'plugins/client/shell/markdown.ts': 'plugins/client/shell/markdown.ts',
  'plugins/server/enterprise.ts': 'plugins/server/enterprise.ts',
  'plugins/server/auth/providers.ts': 'plugins/server/auth/providers.ts',
  'plugins/server/auth/authority.ts': 'plugins/server/auth/authority.ts',
  'plugins/server/auth/routes.ts': 'plugins/server/auth/routes.ts',
  'plugins/server/rbac/policy.ts': 'plugins/server/rbac/policy.ts',
  'recovery/host/auth/password.js': 'recovery/host/auth/password.js',
  'enterprise/package.json': 'packages/enterprise/package.json',
  'enterprise/cordis.patch.yml': 'packages/enterprise/cordis.patch.yml',
  'profile.json': 'profiles/enterprise/package.json',
};

// Include untracked inputs in the inventory: git diff alone misses newly
// added sources. Before a milestone commit, only the exact pinned export
// is eligible. Never compile a directory glob or an incidental extra file.
const paths = ['packages/build', 'packages/enterprise', 'packages/contracts', 'packages/dsh-compat', 'packages/migration',
  'plugins/server', 'plugins/client', 'profiles/enterprise', 'recovery/host/auth/password.js'];
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...paths],
  { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
assert.deepEqual(files.sort(), Object.values(inputs).sort(), 'unexpected product source inventory');
if (process.env.REQUEST === 'release') {
  // Qualification changes may be uncommitted, but the product must be
  // identical to the named candidate, not just to a locally edited pin.
  const { candidateCommit } = versions.qualification;
  execFileSync('git', ['merge-base', '--is-ancestor', candidateCommit, 'HEAD'], { cwd: repo });
  execFileSync('git', ['diff', '--quiet', candidateCommit, '--', ...paths, 'acceptance/runtime'], { cwd: repo });
}

function verify(source, inventory, pins) {
  const hash = createHash('sha256');
  for (const file of inventory) {
    const bytes = readFileSync(join(source, file));
    if (file === 'package-lock.json') assert.equal(createHash('sha256').update(bytes).digest('hex'), pins.buildLockSha256);
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  assert.equal(hash.digest('hex'), pins.sourceSha256, 'product input drift');
}

const builds = ['a', 'b'];
if (['chat', 'admin', 'projects', 'temporary'].includes(process.env.STAGE)) builds.push('m34');
for (const id of builds) {
  const prior = id === 'm34';
  const pins = prior ? versions.shellProfile : versions.productBuild;
  const inventory = Object.keys(inputs).filter(file => !prior ||
    !/\/(history\.ts|admin\.ts|admin\.css|offline\.mjs|projects\.ts|projects\.css|standard\.ts|work\.ts|temporary\.ts|temporary\.css)$/.test(file));
  const dir = join(runtime, id);
  const cwd = join(dir, 'source');
  const output = join(dir, 'package');
  mkdirSync(dir);
  mkdirSync(cwd);
  for (const target of inventory) {
    const path = inputs[target];
    const src = join(repo, path);
    assert.equal(realpathSync(src), src, `linked source: ${path}`);
    const bytes = prior ? execFileSync('git', ['show', `${versions.chatProfile.referenceCommit}:${path}`], { cwd: repo })
      : readFileSync(src);
    mkdirSync(dirname(join(cwd, target)), { recursive: true });
    writeFileSync(join(cwd, target), bytes, { flag: 'wx' });
  }
  verify(cwd, inventory, pins);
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
    appendFileSync(join(cwd, 'plugins/server/enterprise.ts'), '\n// drift\n');
    assert.throws(() => verify(cwd, inventory, pins), /product input drift/);
    console.log('Refused existing output and drifted source');
  }
}
