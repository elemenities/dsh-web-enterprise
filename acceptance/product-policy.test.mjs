// M32.B product policy oracle. Runs in the staged runtime against the
// compiled product modules only; no lab, lib/ or legacy module is imported.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { resolve, permits, capabilities } from './a/source/compiled/plugins/server/rbac/policy.js';
import { policySchema } from './a/source/compiled/packages/contracts/identity.js';

const ISSUER = 'https://idp.example.test';
const ALL = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search',
  'chat.temporary.create', 'agent.personal.run', 'project.list', 'project.read', 'role.manage', 'audit.read'];
const account = (subject, name, groups, extra = {}) => ({
  issuer: ISSUER, subject, name, groups, disabled: false, adminApproved: false, ...extra,
});
const role = (group, allow, deny = []) => ({ group, allow, deny });
const tenant = (id, enabled, roles, accounts) => ({ id, enabled, roles, accounts });
const policy = tenants => policySchema.parse({
  version: 1, revision: 1, local: true, lifetimeSeconds: 300,
  oidc: { issuer: ISSUER, clientId: 'product-test' }, tenants,
});
const identity = (subject, groups) => ({ issuer: ISSUER, subject, groups });
const availability = () => ({
  native: new Set(ALL), environment: new Set(ALL), temporary: true,
});
const resource = (owner, extra = {}) => ({
  tenant: 'north', owner, scope: 'personal', retention: 'persistent', ...extra,
});
const userKey = (issuer, subject) =>
  createHash('sha256').update(JSON.stringify([issuer, subject])).digest('base64url');

test('resolve: opaque stable user key and enabled-account match', () => {
  const p = policy([tenant('north', ['chat.personal.read'], [role('staff', ['chat.personal.read'])], [
    account('alice', 'Alice', ['staff']),
  ])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  assert.equal(access.principal.kind, 'enterprise');
  assert.equal(access.principal.user, userKey(ISSUER, 'alice'));
  assert.notEqual(access.principal.user, 'alice');
  assert.equal(access.principal.tenant, 'north');
  assert.ok(access.grants.has('chat.personal.read'));
  // Same subject under another issuer is a different account.
  const salt = 'A'.repeat(22) + '==';
  const digest = 'A'.repeat(86) + '==';
  const other = policy([tenant('north', ['chat.personal.read'], [role('staff', ['chat.personal.read'])], [
    { issuer: 'local', subject: 'alice', name: 'Alice local', groups: ['staff'], disabled: false, adminApproved: false,
      passwordHash: `scrypt$16384$8$1$${salt}$${digest}` },
  ])]);
  const local = resolve(other, { issuer: 'local', subject: 'alice', groups: ['staff'] });
  assert.ok(local);
  assert.equal(local.principal.user, userKey('local', 'alice'));
  assert.notEqual(local.principal.user, access.principal.user);
});

test('resolve: denies unknown, disabled and unmatched-group identities', () => {
  const p = policy([tenant('north', ['chat.personal.read'], [role('staff', ['chat.personal.read'])], [
    account('alice', 'Alice', ['staff']),
    account('bob', 'Bob', ['staff'], { disabled: true }),
  ])]);
  assert.equal(resolve(p, identity('carol', ['staff'])), undefined);
  assert.equal(resolve(p, identity('bob', ['staff'])), undefined);
  assert.equal(resolve(p, identity('alice', ['visitors'])), undefined);
  assert.equal(resolve(p, identity('alice', [])), undefined);
  assert.equal(resolve(p, identity('alice', ['staff', 'ghost'])).principal.user, userKey(ISSUER, 'alice'));
});

test('resolve: signed claims intersect trusted live account groups', () => {
  // A signed staff membership cannot activate a different trusted role.
  const p = policy([tenant('north', ['chat.personal.read', 'role.manage'], [
    role('staff', ['chat.personal.read']),
    role('admins', ['role.manage']),
  ], [account('alice', 'Alice', ['staff', 'admins', 'other'], { adminApproved: true })])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  assert.ok(!access.grants.has('role.manage'));
  assert.equal(resolve(p, identity('alice', ['other'])), undefined);
  // A signed claim for a group the live account lost never reaches a role.
  const q = policy([tenant('north', ['chat.personal.read'], [
    role('staff', ['chat.personal.read']),
  ], [account('alice', 'Alice', ['staff'])])]);
  assert.deepEqual([...(resolve(q, identity('alice', ['staff', 'ghost']))?.grants ?? [])], ['chat.personal.read']);
});

test('resolve: union role grants minus denies, intersect tenant.enabled', () => {
  const p = policy([tenant('north', ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search'], [
    role('chat', ['chat.personal.create', 'chat.search']),
    role('dev', ['chat.personal.read', 'agent.personal.run']),
    role('blocked', ['chat.search'], ['chat.search']),
  ], [account('alice', 'Alice', ['chat', 'dev', 'blocked'])])]);
  const access = resolve(p, identity('alice', ['chat', 'dev', 'blocked']));
  assert.ok(access);
  assert.deepEqual([...access.grants].sort(), ['chat.personal.create', 'chat.personal.read']);
  assert.ok(!access.grants.has('chat.search'));
  assert.ok(!access.grants.has('agent.personal.run'));
  assert.ok(!access.grants.has('chat.personal.send'));
  // A group with no mapped role contributes nothing; tenant.enabled alone
  // never widens beyond mapped role grants.
  const q = policy([tenant('north', ['chat.personal.create'], [
    role('chat', ['chat.personal.read', 'chat.personal.send']),
  ], [account('bob', 'Bob', ['chat', 'extra'])])]);
  const bob = resolve(q, identity('bob', ['chat', 'extra']));
  assert.ok(bob);
  assert.deepEqual([...bob.grants].sort(), []);
});

test('resolve: role.manage and audit.read require separate adminApproved', () => {
  const p = policy([tenant('north', ['role.manage', 'audit.read', 'chat.personal.read'], [
    role('admins', ['role.manage', 'audit.read', 'chat.personal.read']),
  ], [
    account('admin', 'Admin', ['admins']),
    account('approved', 'Approved', ['admins'], { adminApproved: true }),
  ])]);
  const plain = resolve(p, identity('admin', ['admins']));
  assert.ok(plain);
  assert.ok(!plain.grants.has('role.manage'));
  assert.ok(!plain.grants.has('audit.read'));
  assert.ok(plain.grants.has('chat.personal.read'));
  const approved = resolve(p, identity('approved', ['admins']));
  assert.ok(approved);
  assert.ok(approved.grants.has('role.manage'));
  assert.ok(approved.grants.has('audit.read'));
});

test('resolve: no implicit content for administrative roles', () => {
  const p = policy([tenant('north', ['role.manage', 'audit.read'], [
    role('admins', ['role.manage', 'audit.read']),
  ], [account('admin', 'Admin', ['admins'], { adminApproved: true })])]);
  const access = resolve(p, identity('admin', ['admins']));
  assert.ok(access);
  assert.deepEqual([...access.grants].sort(), ['audit.read', 'role.manage']);
  assert.ok(!access.grants.has('chat.personal.read'));
  assert.ok(!access.grants.has('chat.personal.create'));
  const own = resource(access.principal.user);
  const scope = { ...own, scope: 'tenant' };
  assert.ok(permits(access, 'role.manage', scope, availability()));
  assert.ok(!permits(access, 'role.manage', own, availability()));
  assert.ok(!permits(access, 'role.manage', { ...scope, tenant: 'south' }, availability()));
  assert.deepEqual(capabilities(access, availability()), ['audit.read', 'role.manage']);
});

test('permits: own personal resources pass every gate', () => {
  const p = policy([tenant('north', ['chat.personal.create', 'chat.personal.read', 'chat.personal.send',
    'chat.search', 'chat.temporary.create', 'agent.personal.run', 'model.local.use', 'tool.format_note.use'], [
    role('staff', ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search',
      'chat.temporary.create', 'agent.personal.run', 'model.local.use', 'tool.format_note.use']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const own = resource(access.principal.user);
  const available = availability();
  assert.ok(permits(access, 'chat.personal.create', own, available));
  assert.ok(permits(access, 'chat.personal.read', own, available));
  assert.ok(permits(access, 'chat.personal.send', own, available));
  assert.ok(permits(access, 'chat.search', own, available));
  assert.ok(permits(access, 'agent.personal.run', own, available));
});

test('permits: guessed owner, foreign tenant and unknown actions denied', () => {
  const p = policy([tenant('north', ['chat.personal.read', 'role.manage', 'audit.read'], [
    role('staff', ['chat.personal.read', 'role.manage', 'audit.read']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const available = availability();
  const own = resource(access.principal.user);
  assert.ok(!permits(access, 'chat.personal.read', resource('bob'), available));
  assert.ok(!permits(access, 'chat.personal.read', resource(access.principal.user, { tenant: 'south' }), available));
  assert.ok(!permits(access, 'chat.personal.destroy', own, available));
  assert.ok(!permits(access, 'shell.execute', own, available));
  assert.ok(!permits(access, '', own, available));
  // Admin duties confer no content access: role.manage is granted but the
  // account lacks the separate adminApproved flag, so it is not granted.
  assert.ok(!access.grants.has('role.manage'));
  assert.ok(!access.grants.has('audit.read'));
});

test('permits: stale cached grants and removed capability deny', () => {
  const p = policy([tenant('north', ['chat.personal.read', 'chat.personal.send'], [
    role('staff', ['chat.personal.read', 'chat.personal.send']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const own = resource(access.principal.user);
  assert.ok(permits(access, 'chat.personal.read', own, availability()));
  assert.ok(permits(access, 'chat.personal.send', own, availability()));
  // Native capability withdrawn after resolution: deny despite the grant.
  const nativeOff = availability();
  nativeOff.native.delete('chat.personal.read');
  assert.ok(!permits(access, 'chat.personal.read', own, nativeOff));
  // Environment withdrawn: deny.
  const envOff = availability();
  envOff.environment.delete('chat.personal.send');
  assert.ok(!permits(access, 'chat.personal.send', own, envOff));
  // A grant outside tenant.enabled never reaches Access at all.
  const capped = policy([tenant('north', ['chat.personal.read'], [
    role('staff', ['chat.personal.read', 'chat.personal.send']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const cappedAccess = resolve(capped, identity('alice', ['staff']));
  assert.ok(cappedAccess);
  assert.ok(!cappedAccess.grants.has('chat.personal.send'));
  assert.ok(!permits(cappedAccess, 'chat.personal.send', own, availability()));
});

test('permits: tenant scope cannot substitute for personal ownership', () => {
  const p = policy([tenant('north', ['chat.personal.read'], [
    role('staff', ['chat.personal.read']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const shared = { tenant: 'north', owner: 'someone-else', scope: 'tenant', retention: 'persistent' };
  assert.ok(!permits(access, 'chat.personal.read', shared, availability()));
  assert.ok(!permits(access, 'chat.personal.read', { ...shared, tenant: 'south' }, availability()));
});

test('permits: temporary retention requires availability and the separate grant', () => {
  const p = policy([tenant('north', ['chat.personal.create', 'chat.personal.read'], [
    role('chat', ['chat.personal.create', 'chat.personal.read']),
  ], [account('alice', 'Alice', ['chat'])])]);
  const access = resolve(p, identity('alice', ['chat']));
  assert.ok(access);
  const own = resource(access.principal.user, { retention: 'temporary' });
  const off = availability();
  off.temporary = false;
  assert.ok(!permits(access, 'chat.personal.create', own, off));
  const on = availability();
  assert.ok(!permits(access, 'chat.temporary.create', own, on));
  const granted = policy([tenant('north', ['chat.personal.create', 'chat.temporary.create', 'model.local.use'], [
    role('chat', ['chat.personal.create', 'chat.temporary.create', 'model.local.use']),
  ], [account('alice', 'Alice', ['chat'])])]);
  const g = resolve(granted, identity('alice', ['chat']));
  assert.ok(g);
  assert.ok(permits(g, 'chat.temporary.create', own, on));
  assert.ok(!permits(g, 'chat.temporary.create', resource(g.principal.user), on));
  assert.ok(!permits(g, 'chat.personal.create', own, on));
  assert.ok(!permits(g, 'chat.temporary.create', own, off));
  const missing = policy([tenant('north', ['chat.temporary.create'], [
    role('chat', ['chat.temporary.create']),
  ], [account('alice', 'Alice', ['chat'])])]);
  const m = resolve(missing, identity('alice', ['chat']));
  assert.ok(m);
  assert.ok(!permits(m, 'chat.temporary.create', own, on));
});

test('permits: project eligibility never grants tenant-wide access', () => {
  const p = policy([tenant('north', ['project.list', 'project.read', 'chat.personal.read'], [
    role('staff', ['project.list', 'project.read', 'chat.personal.read']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  assert.ok(access.grants.has('project.list'));
  const project = { tenant: 'north', owner: 'project-1', scope: 'tenant', retention: 'persistent' };
  assert.ok(!permits(access, 'project.list', project, availability()));
  assert.ok(!permits(access, 'project.read', project, availability()));
  assert.deepEqual(capabilities(access, availability()), ['chat.personal.read', 'project.list', 'project.read']);
});

test('capabilities: only usable own actions, sorted, no foreign grants', () => {
  const p = policy([tenant('north', ['chat.personal.create', 'chat.personal.read', 'chat.personal.send',
    'chat.search', 'chat.temporary.create', 'agent.personal.run', 'role.manage', 'project.list', 'model.local.use', 'tool.format_note.use'], [
    role('staff', ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search',
      'chat.temporary.create', 'agent.personal.run', 'role.manage', 'project.list', 'model.local.use', 'tool.format_note.use']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const available = availability();
  const result = capabilities(access, available);
  assert.deepEqual(result, ['agent.personal.run', 'chat.personal.create', 'chat.personal.read',
    'chat.personal.send', 'chat.search', 'chat.temporary.create']);
  assert.deepEqual(result, [...result].sort());
  // Missing capability: not advertised even when granted.
  const envOff = availability();
  envOff.environment.delete('chat.search');
  assert.ok(!capabilities(access, envOff).includes('chat.search'));
  // Native withdrawn for create.
  const nativeOff = availability();
  nativeOff.native.delete('chat.personal.create');
  assert.ok(!capabilities(access, nativeOff).includes('chat.personal.create'));
  // Admin without adminApproved sees no administrative capability.
  assert.ok(!result.includes('role.manage'));
  // List without read does not grant navigation.
  assert.ok(!result.includes('project.list'));
  // Retention unavailable: temporary creation is not advertised; persistent
  // creation stays usable.
  const noTemp = availability();
  noTemp.temporary = false;
  assert.ok(!capabilities(access, noTemp).includes('chat.temporary.create'));
  assert.ok(capabilities(access, noTemp).includes('chat.personal.create'));
});

test('capabilities: empty when nothing is usable', () => {
  const p = policy([tenant('north', ['chat.personal.read'], [
    role('staff', ['chat.personal.read']),
  ], [account('alice', 'Alice', ['staff'])])]);
  const access = resolve(p, identity('alice', ['staff']));
  assert.ok(access);
  const available = availability();
  available.native.clear();
  assert.deepEqual(capabilities(access, available), []);
});
