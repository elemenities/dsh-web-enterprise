// Read-only maintenance fixture: never import or run upstream code. Use a
// retained source directory if supplied, otherwise fetch exact public blobs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const before = '9c2670d3bce5275e0d1610272958121af87787bb';
const after = 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87';
const directory = process.argv[2];
function source(ref, path, hash) {
  const name = (ref === before ? 'old-' : 'new-') + path.replaceAll('/', '_');
  const bytes = directory ? readFileSync(join(directory, name)) : execFileSync('curl', [
    '-q', '--fail', '--silent', '--show-error', '--max-time', '30',
    `https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/${ref}/${path}`,
  ]);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, `drift: ${name}`);
  return bytes.toString();
}
function compare(path, oldHash, newHash, check) {
  check(source(before, path, oldHash), source(after, path, newHash));
  console.log(`PASS  ${path}`);
}
compare('apps/cli/package.json', '1be750ef8002032b9bfb4b2e1c0259308ebe1fd70aa175055d063b88f95f4b4e',
  'c79ad1c07414b5d7243b86aa854fb463f602e3945ed9f11940d802841368f72a', (old, current) => {
    const a = JSON.parse(old), b = JSON.parse(current);
    assert.deepEqual([a.version, b.version], ['0.2.2-rc.5', '0.3.0-rc.1']);
    assert.deepEqual([a.engines.node, b.engines.node], ['>=24.9.0', '^24.22.3 || >=26.13.1']);
    assert.ok(!old.includes('@deepseek-ai/dsh-sdk-preset') && current.includes('@deepseek-ai/dsh-sdk-preset'));
  });
const loader = '3aaddccc788734dbcea920f078ae7f8209f57b3330e8431d2f4a5936cf65558f';
compare('packages/boot/app-boot/src/plugin-compatibility.ts', loader, loader, (old, current) => {
  assert.equal(old, current);
  assert.match(current, /includePrerelease: true/);
});
function added(contract) {
  return (old, current) => {
    assert.ok(!old.includes(contract));
    assert.ok(current.includes(contract));
  };
}
compare('packages/host/webserver/src/index.ts', '84bc7eeb1777f6a759ed880d81f04d15270ab533eb3206c32218a7d81c94cf2d',
  'bf77537d4cd43a58d2aace2b9ed88fce3da14a727252404818d988724aa8f0d2', added('webserver/authorize'));
compare('packages/bundle/web-app/cordis.patch.yml', '58dffac57b73cd06b84fb81e6adcfcf3ba7175952e607c0753b5535712388afe',
  'b35257903a28d7a94f44539cf0a05b4b8b8163165e52b98fab295323cb704773', (old, current) => {
    for (const text of [old, current]) assert.match(text, /- id: connection$/m);
    added('- id: tool-session-control')(old, current);
  });
compare('packages/workspace/workspace/src/index.ts', '5e7963d38ddb6f0ed8d2be73efed023e7c31cc175e2aae5924401fb226a396ec',
  '9240a563f3ae9c3148c1dda51f463d92ccc54498d024334efe5ddc944c72738b', added('class WorkspaceActiveSessionsError'));
compare('packages/core/session/src/index.ts', '8941b4c7a45debf2443b0f937830f806130167e3ef53426833f7225dd5a8bb8f',
  '761bd45db5acfd1d7d42c1196b3bd68ff004299b67487fb3aa2d6e9108927cff', (old, current) => {
    assert.match(old, /export class SessionStore extends Service/);
    assert.match(current, /export type \{ SessionStore \}/);
    added('checkSessionLog')(old, current);
  });
