// Historical Git objects only: do not install or import a parent package.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const BASE = '18a57c345e8bea570de37e0154ebf0abeb181787';
const TIP = '380c7f06317119e2bbfe8c7908931e8032f86bf7';
const PROD = '9dec8f1186220ad7d5f07473fc727abdaf1e2e9e';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
const show = (ref, path) => git('show', `${ref}:${path}`);
const json = (ref, path) => JSON.parse(show(ref, path));
const lines = text => text.split('\n').filter(Boolean);
const check = (name, verify) => {
  verify();
  console.log(`PASS  ${name}`);
};

check('the observed parent window is already in the product', () => {
  assert.equal(git('merge-base', BASE, TIP), BASE);
  assert.equal(git('merge-base', TIP, PROD), TIP);
  assert.equal(git('rev-list', '--count', `${BASE}..${TIP}`), '6');
});
check('public subpaths and package identity', () => {
  const tip = json(TIP, 'package.json');
  const prod = json(PROD, 'package.json');
  assert.deepEqual(tip.exports, json(BASE, 'package.json').exports);
  assert.equal(tip.exports['./invariant'], './lib/invariant.js');
  delete tip.exports['./invariant'];
  assert.deepEqual(prod.exports, tip.exports);
  assert.equal(prod.name, tip.name);
  assert.equal(prod.version, tip.version);
});
check('tip inlined @duiba deps to relative modules; root row exposes apply()', () => {
  assert.match(show(TIP, 'lib/host/auth-local.js'), /from "\.\.\/core\/auth\.js"/);
  assert.match(show(TIP, 'lib/host/auth-local.js'), /from "\.\/connection-enterprise\.js"/);
  assert.match(show(TIP, 'lib/host/session-access.js'), /from "\.\.\/core\/session-access\.js"/);
  assert.match(show(TIP, 'lib/index.js'), /export default \{ apply\(\) \{\} \}/);
  assert.ok(lines(show(BASE, 'lib/index.js')).includes('export default {}'), 'base root row is a bare no-op object');
  // The inline commit 791d0506 predates tip, so prod carries the same shape.
  assert.match(show(PROD, 'lib/host/auth-local.js'), /from "\.\.\/core\/auth\.js"/);
  assert.match(show(PROD, 'lib/index.js'), /export default \{ apply\(\) \{\} \}/);
});
check('tip removed roster client inject edges; product kept them removed', () => {
  const dependencies = ['@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-client-runtime'];
  assert.ok(json(BASE, 'package.json').dsh.client.inject.length === 6);
  assert.deepEqual(json(TIP, 'package.json').dsh.client.inject, []);
  assert.deepEqual(json(PROD, 'package.json').dsh.client.inject, []);
  for (const dep of dependencies) {
    assert.ok(lines(show(BASE, 'lib/client.js')).some(l => l.includes(`"${dep}"`)), `base client bundles ${dep}`);
    assert.ok(!lines(show(TIP, 'lib/client.js')).some(l => l.includes(`"${dep}"`)), `tip dropped ${dep}`);
  }
});

check('product keeps the parent contracts and adds revocation hooks', () => {
  const added = lines(git('diff', '--name-only', '--diff-filter=A', BASE, TIP, '--', 'lib/core'));
  for (const name of ['auth.js', 'session-access.js']) assert.ok(added.includes('lib/core/' + name));
  assert.equal(show(TIP, 'lib/core/session-access.js'), show(PROD, 'lib/core/session-access.js'));
  const tipAuth = show(TIP, 'lib/core/auth.js'), prodAuth = show(PROD, 'lib/core/auth.js');
  const exportLine = 'export { AuthDirectoryService, AuthService, AuthService as default, currentPrincipal, withPrincipal }';
  assert.ok(tipAuth.includes(exportLine), 'tip export surface');
  assert.ok(prodAuth.includes(exportLine), 'product keeps the same public export surface');
  for (const addition of ['onSessionsRevoked', 'rpcPolicyGeneration', 'eventAnswerPolicies']) {
    assert.ok(!tipAuth.includes(addition), `tip lacks ${addition}`);
    assert.ok(prodAuth.includes(addition), `product adds ${addition}`);
  }
  // The new seams are consumed carrier-side, not re-exported.
  assert.match(show(PROD, 'lib/host/connection-enterprise.js'), /onSessionsRevoked/);
  assert.match(show(PROD, 'lib/host/connection-enterprise.js'), /rpcPolicyGeneration/);
});
check('carrier and route composition: patch rows unchanged base -> tip; product extended denies', () => {
  assert.equal(show(BASE, 'cordis.patch.yml'), show(TIP, 'cordis.patch.yml'));
  const tipRows = lines(show(TIP, 'cordis.patch.yml')).filter(l => /^\s*- id:/.test(l)).length;
  const prodDisabled = lines(show(PROD, 'cordis.patch.yml')).filter(l => /disabled: true/.test(l)).length;
  assert.equal(tipRows, 7); // connection + 6 inserted enterprise rows
  assert.ok(prodDisabled >= 30, `product default-denied ${prodDisabled} native rows`);
  // Same composition IDs do not imply identical route behavior.
  for (const id of ['connection-enterprise', 'auth-local', 'enterprise-remotes', 'ui-enterprise', 'session-access', 'enterprise-client']) {
    assert.ok(lines(show(TIP, 'cordis.patch.yml')).some(l => l.includes(`- id: ${id}`)), id);
    assert.ok(lines(show(PROD, 'cordis.patch.yml')).some(l => l.includes(`- id: ${id}`)), id);
  }
  // Product retargets the carrier seat from webRuntime to webStartup.
  assert.match(show(TIP, 'cordis.patch.yml'), /inject: \[webRuntime\]/);
  assert.match(show(PROD, 'cordis.patch.yml'), /inject: \[webStartup\]/);
});

check('declared storage versions and table registrations', () => {
  for (const [file, version] of [['auth-local.js', 1], ['session-access.js', 3]]) {
    const source = ref => show(ref, 'lib/host/' + file);
    const registrations = ref => lines(source(ref)).filter(line => line.includes('domainTable('));
    const expected = registrations(BASE);
    assert.ok(expected.length);
    for (const ref of [BASE, TIP, PROD]) {
      assert.deepEqual(registrations(ref), expected);
      assert.match(source(ref), new RegExp(`defineDomain\\(\\{[^}]*version: ${version},`));
    }
  }
});
