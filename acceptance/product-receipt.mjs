// Private qualification only. Lock locations preserve nested versions and
// dependency edges; this inventory is not a license or an installed-image SBOM.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import versions from '../compatibility/supported-versions.json' with { type: 'json' };

const repo = join(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const read = file => JSON.parse(readFileSync(file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = file => hash(readFileSync(file));
const fields = ['name', 'version', 'license', 'integrity', 'inBundle', 'dev', 'optional', 'os', 'cpu',
  'dependencies', 'devDependencies', 'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies'];
function inventory(file) {
  const bytes = readFileSync(file);
  const { packages, lockfileVersion } = JSON.parse(bytes);
  const graph = {};
  for (const [location, pkg] of Object.entries(packages)) {
    assert.ok(!location || location.startsWith('node_modules/'));
    graph[location] = Object.fromEntries(fields.filter(key => key in pkg).map(key => [key, pkg[key]]));
  }
  return { sha256: hash(bytes), lockfileVersion, packages: graph };
}

const [pack] = read('a/pack.json');
const archive = readFileSync(join('a', pack.filename));
const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
assert.equal(integrity, versions.productBuild.packedPluginIntegrity);
assert.equal(pack.id, versions.productBuild.package);
assert.equal(archive.length, pack.size);
const schema = ['packages/migration/offline.mjs', 'packages/contracts/identity.ts',
  'plugins/server/conversation/chat.ts', 'plugins/server/conversation/history.ts',
  'plugins/server/conversation/projects.ts', 'plugins/server/conversation/work.ts'];
const { tag, tagCommit } = versions.historicalBaseline;
// CI checks out the fork, not DSH. Resolve only the public runtime tag if
// absent locally; prefer a peeled commit for annotated tags.
const ref = `refs/tags/${tag}`;
const localTag = git('tag', '--list', tag) ? git('rev-parse', `${ref}^{commit}`) : null;
if (localTag) assert.equal(localTag, tagCommit);
else {
  const refs = execFileSync('git', ['ls-remote', '--exit-code', '--tags',
    'https://github.com/deepseek-ai/deepseek-harness.git', ref, `${ref}^{}`],
  { cwd: process.env.ROOT, timeout: 30_000, encoding: 'utf8' });
  const tags = new Map(refs.trim().split('\n').map(line => line.split('\t').reverse()));
  assert.equal(tags.get(`${ref}^{}`) ?? tags.get(ref), tagCommit, 'unverified runtime tag');
}
const parent = versions.enterpriseParent.observedTip;
assert.equal(git('merge-base', parent, 'HEAD'), parent);
const receipt = {
  schema: 'dsh.m39.private-receipt.v1', status: 'HOLD', redistribution: 'BLOCKED',
  git: { head: git('rev-parse', 'HEAD'), candidate: versions.qualification.candidateCommit, parent, tag, tagCommit, localTag,
    dirty: Boolean(git('status', '--porcelain')), sourceSha256: versions.productBuild.sourceSha256 },
  environment: { node: process.version, arch: process.arch, platform: process.platform,
    workerImage: process.env.FIXTURE_IMAGE ?? null, nodeSha256: digest(process.execPath) },
  tooling: {
    dsh: read('node_modules/@deepseek-ai/dsh/package.json').version,
    npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
    pnpm: read('node_modules/pnpm/package.json').version,
    playwright: read('node_modules/playwright/package.json').version,
    chromiumArchiveSha256: process.env.CHROMIUM_SHA,
  },
  locks: { runtime: inventory('package-lock.json'), bootstrap: inventory('../node/package-lock.json'),
    build: inventory('b/source/package-lock.json') },
  archive: { id: pack.id, bytes: archive.length, sha256: hash(archive), integrity },
  profileSha256: digest('profile.json'),
  members: Object.fromEntries(pack.files.map(({ path }) => [path, digest(join('a/package', path))])),
  schemaInputs: Object.fromEntries(schema.map(path => [path, digest(join('b/source', path))])),
};
assert.match(receipt.tooling.chromiumArchiveSha256, /^[a-f0-9]{64}$/);
assert.equal(receipt.tooling.dsh, versions.productBuild.runtime);
assert.equal(receipt.locks.runtime.sha256, versions.candidate.runtimeLockSha256);
assert.equal(receipt.locks.build.sha256, versions.productBuild.buildLockSha256);
assert.equal(receipt.archive.sha256, versions.qualification.archiveSha256);
writeFileSync('receipt.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(`M39 ${pack.id}: ${archive.length} bytes, sha256 ${receipt.archive.sha256}, receipt ${digest('receipt.json')}`);
