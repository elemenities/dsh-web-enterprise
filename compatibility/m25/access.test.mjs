import assert from 'node:assert/strict';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { Storage } from '@deepseek-ai/dsh-storage';
import * as json from '@deepseek-ai/dsh-storage-json';
import * as domain from '@deepseek-ai/dsh-storage-domain';
import { LocalAuthService } from '../reference/lib/host/auth-local.js';
import { client, fetchLocal, prompt, sessionCookie, signIn } from './client.mjs';
import { Directory } from './identity.mjs';
import { grant, laboratory, scratch } from './lab.mjs';

const list = '/conversations';
test('OIDC rotation, CSRF, expiry, provisioning, disabled account, policy and storage outage', async t => {
  let now = Date.now();
  const lab = await laboratory(t, { now: () => now });
  const { issuer } = lab.provider;
  const first = await signIn(lab);
  const alice = await signIn(lab, 'alice', first.cookie);
  assert.notEqual(alice.cookie, first.cookie);
  assert.notEqual(alice.me.csrf, first.me.csrf);
  await first.api('/me', 'GET', undefined, 401);
  const bob = await signIn(lab, 'bob');
  assert.equal(lab.db.prepare('SELECT count(DISTINCT user) AS n FROM principals').get().n, 2);
  await alice.api(list, 'POST', prompt('discard'), 403, { 'x-csrf': bob.me.csrf });
  await alice.api(list, 'POST', prompt('discard'), 403, { origin: issuer });
  await alice.api(list, 'POST', prompt('discard'), 403, { 'x-csrf': '' });
  await alice.api('/local', 'POST', { username: 'alice', password: randomUUID() }, 403, { 'x-login': 'local' });
  await alice.api('/logout', 'POST', {});
  await alice.api('/me', 'GET', undefined, 401);
  now += 900_001;
  await bob.api('/me', 'GET', undefined, 401);
  const active = await signIn(lab);
  lab.directory.change(issuer, 'alice', { disabled: true });
  await active.api(list, 'GET', undefined, 403);
  await signIn(lab, 'alice', '', 403);
  lab.directory.change(issuer, 'alice', { disabled: false });
  await active.api(list, 'GET', undefined, 403);
  const restored = await signIn(lab);
  lab.directory.available = false;
  await restored.api('/capabilities', 'GET', undefined, 503);
  await restored.api(list, 'POST', prompt('discard'), 503);
  lab.directory.available = true;
  lab.db.exec('ALTER TABLE principals RENAME TO offline');
  await restored.api(list, 'GET', undefined, 503);
  assert.equal(lab.supervisor.size, 0);
});

test('only explicit membership; administrator, conflicting assignments and environment deny content', async t => {
  const entry = { ...grant, issuer: 'test', subject: 'alice', tenant: 'north', group: 'employees' };
  assert.throws(() => new Directory([entry, entry]), /denied/);
  assert.throws(() => new Directory([{ ...entry, group: 'other' }]), /denied/);
  const directory = new Directory([entry]);
  for (const groups of [[], ['admins', 'employees'], ['suspended', 'employees']]) {
    assert.throws(() => directory.resolve({ ...entry, groups }), /denied/);
  }
  assert.throws(() => directory.resolve({ ...entry, subject: 'unmapped', groups: ['employees'] }), /denied/);
  const lab = await laboratory(t);
  const admin = await signIn(lab, 'admin');
  assert.equal((await admin.api('/capabilities')).personalChat, false);
  assert.deepEqual(await admin.api('/models'), { models: [] });
  await admin.api(list, 'GET', undefined, 403);
  await admin.api(list, 'POST', prompt('discard'), 403);
  lab.directory.change(lab.provider.issuer, 'admin', { adminApproved: false });
  await signIn(lab, 'admin', '', 403);
  for (const denied of [{ persistent: false }, { nativeChat: false }, { environmentEnabled: false }, { denied: ['model:local'] }]) {
    lab.directory.change(lab.provider.issuer, 'alice', { ...grant, denied: [], ...denied });
    const actor = await signIn(lab);
    assert.deepEqual((await actor.api('/capabilities')).modes, []);
    await actor.api(list, 'POST', prompt('discard'), 403);
  }
  assert.equal(lab.supervisor.size, 0);
});

test('opt-in shipped local identity stays separate from the same OIDC subject and respects disablement', async t => {
  const root = scratch();
  const password = randomBytes(24).toString('hex');
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const stamp = new Date().toISOString();
  const alice = { username: 'alice', displayName: 'Local', roles: ['member'], disabled: false,
    passwordHash: `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`, createdAt: stamp, updatedAt: stamp };
  writeFileSync(join(root, 'auth.json'), JSON.stringify({ unit: { name: 'auth', version: 1 }, global: { seeded: true },
    tables: { users: { alice }, roles: { member: { label: 'Member', builtIn: true, permissions: [] } }, groups: {}, login_sessions: {} } }));
  const ctx = new Context();
  t.after(() => ctx[Context.root].fiber.dispose());
  await ctx.plugin(Storage);
  await ctx.plugin(json, { root });
  await ctx.plugin(domain, { backend: 'json' });
  await ctx.plugin(LocalAuthService, { sessionIdleSeconds: 3600, sessionAbsoluteSeconds: 86400 });
  const local = ctx.get('auth');
  await local.whenReady();
  const lab = await laboratory(t, { local });
  const oidc = await signIn(lab);
  const credentials = { username: 'alice', password };
  await oidc.api('/local', 'POST', credentials, 403);
  const response = await oidc.raw('/local', 'POST', credentials, { 'x-login': 'local' });
  assert.equal(response.status, 200);
  const logged = await client(lab, sessionCookie(response));
  assert.equal(logged.me.name, 'Local user');
  assert.equal(lab.db.prepare('SELECT count(DISTINCT user) AS n FROM principals WHERE subject=?').get('alice').n, 2);
  await local.updateUser('alice', { disabled: true }, 'operator');
  await logged.api(list, 'GET', undefined, 401);
  await logged.api('/local', 'POST', credentials, 401, { 'x-login': 'local' });
});

test('authorization precedes paging, foreign first page, no counts or snippets, scoped stale cursors', async t => {
  const lab = await laboratory(t);
  const alice = await signIn(lab), bob = await signIn(lab, 'bob');
  // Metadata-only scale fixture through the catalog, not a native transcript.
  for (const subject of ['alice', 'bob']) {
    const owner = lab.db.prepare('SELECT user,tenant FROM principals WHERE subject=?').get(subject);
    for (let i = 0; i < 24; i++) {
      const row = { id: randomUUID(), native: randomUUID(), store: randomUUID() };
      const input = prompt(`match ${subject} ${i}`), attempt = randomUUID();
      const catalog = lab.chat.catalog;
      catalog.claim(owner, row.id, input.key, catalog.receipt(owner, null, input).digest, attempt);
      catalog.own(owner, row, input, true, attempt);
      catalog.finish(row.id, attempt, 'completed');
    }
  }
  const top = lab.db.prepare('SELECT title FROM conversations ORDER BY changed DESC LIMIT 20').all();
  assert.ok(top.every(item => item.title.includes('bob')));
  const first = await alice.api(list + '?q=match');
  assert.equal(first.items.length, 20);
  assert.deepEqual(Object.keys(first), ['items', 'next']);
  const route = `${list}?q=match&cursor=${first.next}`;
  const last = await alice.api(route);
  assert.equal(last.next, null);
  assert.deepEqual([...first.items, ...last.items].map(item => item.title), Array.from({ length: 24 }, (_, i) => `match alice ${23 - i}`));
  assert.deepEqual(Object.keys(last.items[0]), ['id', 'title', 'archived']);
  await bob.api(route, 'GET', undefined, 409);
  await alice.api(route.replace('match', 'other'), 'GET', undefined, 409);
  await alice.api(`${list}/${last.items[0].id}`, 'PATCH', { title: 'renamed' });
  await alice.api(route, 'GET', undefined, 409);
  const cursor = (await alice.api(list)).next;
  lab.directory.change(lab.provider.issuer, 'alice', { denied: ['search'] });
  await alice.api(`${list}?cursor=${cursor}`, 'GET', undefined, 403);
  const restricted = await signIn(lab);
  assert.equal((await restricted.api('/capabilities')).search, false);
  await restricted.api(list + '?q=match', 'GET', undefined, 403);
  await restricted.api(`${list}?cursor=${cursor}`, 'GET', undefined, 409);
});

test('versioned strict write contracts, limits, only public assets outside identity', async t => {
  const lab = await laboratory(t);
  const actor = await signIn(lab);
  await actor.api(list, 'POST', { ...prompt('discard'), mode: 'standard' }, 403);
  for (const extra of [{ mode: 'temporary' }, { model: 'foreign' }, { cwd: '/' }, { tenant: 'other' },
    { user: 'bob' }, { workspace: randomUUID() }, { tool: 'command' }, { temporary: true }, { text: '' }, { text: 'x'.repeat(4097) }]) {
    await actor.api(list, 'POST', { ...prompt('discard'), ...extra }, 400);
  }
  await actor.api(list, 'POST', prompt('x'.repeat(17000)), 413);
  await actor.api(list, 'POST', prompt('discard'), 415, { 'content-type': 'text/plain' });
  await actor.api(list + '?q=1&q=2', 'GET', undefined, 400);
  for (const route of ['/admin', '/projects', '/agent', '/temporary', '/terminal', '/mcp', '/skills', '/automation', '/approval',
    '/workspace', '/models/other', '/files', '/uploads', '/download', '/native', '/audit', '/preferences']) {
    await actor.api(route, 'GET', undefined, 404);
    await actor.api(route, 'POST', {}, 404);
  }
  for (const path of ['/api/v1/me', '/api/v1/conversations', `/api/v1/conversations/${randomUUID()}/events`]) {
    assert.equal((await fetchLocal(lab.origin + path)).status, 401);
  }
  for (const path of ['/ws', '/rpc', '/private', '/auth.json', '/lib/', '/app.js.map', '/static/', '/runtime', '/audit']) {
    assert.equal((await fetchLocal(lab.origin + path)).status, 404);
  }
  assert.equal(lab.supervisor.size, 0);
});
