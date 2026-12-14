import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prompt, signIn, terminal } from '../m25/client.mjs';
import { managedLab } from './fixtures.mjs';

const preview = (admin, { policy, revision }, status = 200) => admin.api('/admin/preview', 'POST', { policy, revision }, status);
const apply = (admin, revision, ticket, status = 200) => admin.api('/admin/apply', 'POST', { revision, ticket, confirm: true }, status);

test('allowlisted employees only: operational duties do not grant data, role assignment or other-tenant control', async t => {
  const lab = await managedLab(t);
  const admin = await signIn(lab, 'admin'), auditor = await signIn(lab, 'auditor'), alice = await signIn(lab);
  const { policy, revision, subjects, available } = await admin.api('/admin/policy');
  assert.ok(!subjects.includes('admin') && !subjects.includes('bob') && !available.includes('role.manage'));
  assert.deepEqual((await (await signIn(lab, 'southadmin')).api('/admin/policy')).subjects, ['bob']);
  for (const actor of [alice, auditor]) {
    await actor.api('/admin/policy', 'GET', undefined, 403);
    await preview(actor, { revision, policy }, 403);
    await actor.api('/admin/apply', 'POST', {}, 403);
    await actor.api('/admin/health', 'GET', undefined, 403);
  }
  for (const route of ['/conversations', '/projects', '/temporary']) await admin.api(route, 'GET', undefined, 403);
  await admin.api('/conversations', 'POST', prompt('never accepted'), 403);
  await admin.api('/admin/preview', 'POST', { revision, policy, tenant: 'south' }, 400);
  for (const change of [
    { assignments: [{ subject: 'bob', roles: ['developer'] }] },
    { groups: [{ name: 'crew', members: ['admin'], roles: ['developer'] }] },
    { assignments: [{ subject: 'alice', roles: ['unknown'] }] },
    { assignments: [policy.assignments[0], policy.assignments[0]] },
    { roles: [{ name: 'chat', allow: [], deny: [] }] },
    { roles: [...policy.roles, { name: 'ops', allow: ['audit.read'], deny: [] }] },
    { roles: [...policy.roles, { name: 'power', allow: ['shell'], deny: [] }] },
    { connector: 'remote' }, { turnLimit: 0 }, { model: 'other' },
  ]) await preview(admin, { revision, policy: { ...policy, ...change } }, 400);
  await alice.api('/preferences', 'POST', { simple: false, theme: 'light', projects: true }, 400);
  await alice.api('/projects', 'GET', undefined, 403);
  assert.equal((await admin.api('/admin/policy')).revision, revision);
  assert.equal(lab.supervisor.size, 0);
});

test('preview bound to fresh login, one-use confirmation and simultaneous revision compare-and-swap', async t => {
  let now = Date.now();
  const lab = await managedLab(t, { now: () => now });
  const old = await signIn(lab, 'admin');
  const current = await old.api('/admin/policy');
  current.policy.assignments.push({ subject: 'alice', roles: ['developer'] });
  now += 60_001;
  const { ticket } = await preview(old, current);
  assert.equal((await apply(old, current.revision, ticket, 409)).code, 'reauthenticate');
  const a = await signIn(lab, 'admin'), b = await signIn(lab, 'admin');
  const first = await preview(a, current), second = await preview(b, current);
  await apply(b, current.revision, first.ticket, 409);
  await a.api('/admin/apply', 'POST', { revision: current.revision, ticket: first.ticket, confirm: false }, 400);
  const writes = await Promise.all([[a, first], [b, second]].map(([actor, change]) =>
    actor.raw('/admin/apply', 'POST', { ticket: change.ticket, revision: current.revision, confirm: true })));
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  for (const result of writes) await result.body.cancel();
  await apply(a, current.revision, first.ticket, 409);
  await preview(a, current, 409);
  assert.equal((await a.api('/admin/policy')).revision, current.revision + 1);
  assert.equal((await (await signIn(lab)).api('/capabilities')).projects, true);
});

test('provisioning, group deny precedence, model withdrawal, durable preferences and clean rollback', async t => {
  const lab = await managedLab(t);
  const alice = await signIn(lab), admin = await signIn(lab, 'admin'), bob = await signIn(lab, 'bob');
  const prefs = { theme: 'dark', simple: true };
  await alice.api('/preferences', 'POST', prefs);
  const { id } = await alice.api('/conversations', 'POST', prompt('private history'));
  await terminal(alice, id);
  const current = await admin.api('/admin/policy');
  current.policy.roles.push({ name: 'restricted', allow: ['search'], deny: ['search', 'agent'] });
  current.policy.groups.push({ name: 'limited', roles: ['restricted'], members: ['dev'] });
  current.policy.provision = 'none';
  const { ticket, access } = await preview(admin, current);
  assert.ok(!JSON.stringify(access).includes('private history'));
  const grants = access.find(item => item.subject === 'dev').grants;
  assert.ok(grants.includes('chat') && !grants.includes('agent') && !grants.includes('search'));
  assert.deepEqual(access.find(item => item.subject === 'alice').grants, []);
  const next = await apply(admin, current.revision, ticket);
  await alice.api('/capabilities', 'GET', undefined, 403);
  assert.equal((await bob.api('/capabilities')).personalChat, true);
  const denied = await signIn(lab);
  await denied.api(`/conversations/${id}/history`, 'GET', undefined, 403);
  assert.deepEqual(await denied.api('/preferences'), prefs);
  await denied.api('/preferences', 'POST', { theme: 'system', simple: false });
  const dev = await signIn(lab, 'dev');
  await dev.api('/conversations?q=private', 'GET', undefined, 403);
  assert.equal((await dev.api('/capabilities')).personalAgent, false);
  await lab.restart();
  const returning = await signIn(lab, 'admin');
  const rollback = await returning.api('/admin/preview', 'POST', { revision: next.revision, rollback: true });
  const restored = await apply(returning, next.revision, rollback.ticket);
  const owner = await signIn(lab);
  assert.deepEqual(await owner.api('/preferences'), prefs);
  assert.equal((await owner.api(`/conversations/${id}/history`)).messages[0].text, 'private history');
  restored.policy.model = false;
  const change = await preview(returning, restored);
  const disabled = change.access.find(row => row.subject === 'dev');
  assert.deepEqual(disabled.features, ['projects']);
  assert.ok(!disabled.grants.includes('model:local'));
  await apply(returning, restored.revision, change.ticket);
  const limited = await signIn(lab, 'dev');
  assert.deepEqual(await limited.api('/models'), { models: [] });
  await limited.api('/conversations', 'POST', prompt('denied'), 403);
  await limited.api('/temporary', 'POST', {}, 403);
});
