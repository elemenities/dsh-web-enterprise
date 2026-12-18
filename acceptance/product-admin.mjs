import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

// The launcher owns the only authority. Use distinct browser contexts and
// direct HTTP sessions; never inject client state or call policy internals.
export async function exerciseAdmin({ run, sign, me, api, origin, policy, save, path, user, browser, password }) {
  const [north, south] = policy.tenants;
  const local = north.accounts.find(a => a.issuer === 'local');
  const chat = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send'];
  const personal = 'settings.personal';
  const role = (group, ...allow) => ({ group, allow, deny: [] });
  const agent = ['agent.personal.run', 'model.local.use', 'tool.format_note.use'];
  north.enabled = [...chat, personal, 'role.manage', 'audit.read', ...agent, 'project.list', 'project.read', 'chat.temporary.create'];
  north.roles = [role('employees', ...chat, personal), role('admins', 'role.manage', 'audit.read'),
    role('agents', ...agent), role('members', 'project.list', 'project.read')];
  north.accounts.push({ ...local, subject: 'agent', name: 'Agent only', groups: ['agents'] },
    { ...local, subject: 'member', name: 'Project member', groups: ['members'] });
  south.enabled = [...chat, 'audit.read'];
  south.roles = [role('employees', ...chat), role('admins', 'audit.read')];
  south.accounts.push({ ...user('auditor', ['admins']), adminApproved: true });
  save();
  const disk = () => JSON.parse(readFileSync(path));
  const errors = [];
  const pageFor = async (name, local = false) => {
    const page = await browser.newPage({ viewport: { width: local ? 390 : 1280, height: 800 } });
    page.on('pageerror', e => errors.push(e.name));
    page.setDefaultTimeout(10_000);
    await page.goto(origin());
    if (local) {
      await page.locator('#username').fill(name);
      await page.locator('#password').fill(password);
      await page.locator('#local button').click();
    } else {
      await page.locator('#oidc').click();
      await page.getByRole('link', { name, exact: true }).click();
    }
    await page.locator('#app').waitFor();
    return page;
  };
  const read = async (token, route, status = 200, body, csrf) => {
    const headers = body ? { origin: origin(), 'content-type': 'application/json', 'x-csrf': csrf ?? (await me(token)).csrf } : {};
    const response = await api(route, token, headers, body && JSON.stringify(body));
    assert.equal(response.status, status, `${route}: ${response.status} expected ${status}`);
    assert.match(response.headers.get('cache-control'), /no-store/);
    if (status === 204 || status === 401) return;
    const value = await response.json();
    if (status >= 400) assert.deepEqual(value, { version: 1, code: ({ 400: 'invalid_request', 403: 'denied', 409: 'conflict' })[status],
      request: response.headers.get('x-request-id') });
    if (route.startsWith('admin/')) assert.doesNotMatch(JSON.stringify(value), /password|scrypt|issuer|subject|workspace|conversation|sessionId|\/state\/|\/tmp\//i);
    return value;
  };
  const session = async page => '__Host-session=' + (await page.context().cookies(origin())).find(c => c.name === '__Host-session').value;
  const prefs = { theme: 'dark', simple: true };
  let retained, stale, revision;
  await run(async () => {
    const admin = await sign('admin'), alice = await sign('alice'), bob = await sign('bob');
    const auditOnly = await pageFor('Auditor');
    const restricted = await session(auditOnly);
    await auditOnly.locator('#admin-audit-open').click();
    await auditOnly.locator('#admin-audit-entries').waitFor();
    assert.equal(await auditOnly.locator('#admin-open, #admin-prefs-open').count(), 0);
    await read(restricted, 'admin/policy', 403);
    await read(restricted, 'conversations', 403);
    await auditOnly.close();
    for (const name of ['agent', 'member']) {
      const page = await pageFor(name, true);
      const token = await session(page);
      assert.deepEqual((await read(token, 'capabilities')).actions, []);
      assert.equal(await page.locator('#controls button, #composer:visible, #sidebar:visible').count(), 0);
      for (const route of ['agent', 'projects', 'projects/create', 'workspace', 'conversations', 'admin/policy']) await read(token, route, 403);
      await page.close();
    }
    const employee = await pageFor('Alice');
    await employee.locator('#admin-prefs-open').click();
    await employee.locator('#admin-theme').selectOption('dark');
    await employee.locator('#admin-simple').check();
    await employee.locator('#admin-preferences-save').click();
    await employee.locator('html[data-theme="dark"][data-simple]').waitFor();
    assert.equal(await employee.locator('html').evaluate(el => getComputedStyle(el).colorScheme), 'dark');
    await employee.getByRole('button', { name: 'Close', exact: true }).click();
    assert.deepEqual(await read(alice, 'preferences'), prefs);
    assert.equal(await employee.locator('#admin-open, #admin-audit-open').count(), 0);
    assert.equal((await employee.request.get(origin() + '/admin')).status(), 403);
    for (const route of ['admin/policy', 'admin/audit', 'projects', 'agent', 'temporary', 'files', 'tools', 'approvals',
      'mcp', 'skills', 'automation', 'subagents', 'terminal', 'models', `projects/${randomUUID()}`, `workspace/${randomUUID()}`]) {
      await read(alice, route, 403);
    }
    for (const route of ['projects/search', 'projects/join', 'projects/create', 'workspace/update', 'temporary', 'subagents']) {
      await read(alice, route, 403, { id: randomUUID() });
    }
    await read(alice, 'preferences', 400, { ...prefs, grants: ['role.manage'] });
    await read(bob, 'preferences', 403);
    await read(admin, 'conversations', 403);
    const items = (await read(alice, 'conversations')).items;
    retained = items.find(item => item.status === 'completed').id;
    for (const part of ['history', 'events']) await read(admin, `conversations/${retained}/${part}`, 403);
    const view = await read(admin, 'admin/policy');
    revision = view.revision;
    assert.deepEqual(view.members.map(m => m.name).sort(), ['Agent only', 'Project member', 'alice', 'alice']);
    assert.ok(!view.grants.includes('role.manage') && !view.grants.includes('audit.read') && !view.rollback);
    const draft = { revision, roles: view.roles, assignments: view.members.map(({ id, groups }) => ({ id, groups })) };
    const preview = (data, status) => read(admin, 'admin/preview', status, data);
    await read(alice, 'admin/preview', 403, draft);
    await read(admin, 'admin/preview', 403, draft, 'invalid');
    await preview({ ...draft, tenant: 'south' }, 400);
    await preview({ ...draft, revision: revision - 1 }, 409);
    await preview({ ...draft, roles: [...draft.roles, role('admins', ...chat)] }, 403);
    await preview({ ...draft, roles: [...draft.roles, role('fake', 'role.manage')] }, 403);
    for (const token of [admin, bob]) {
      const assignments = [...draft.assignments];
      assignments[0] = { id: (await me(token)).user, groups: ['employees'] };
      await preview({ ...draft, assignments }, 403);
    }
    const temporary = await preview({ ...draft, roles: draft.roles.map(r => r.group === 'employees'
      ? role('employees', 'chat.temporary.create') : r) }, 200);
    const temporaryOnly = temporary.effective.find(e => e.id === view.members.find(m => m.name === 'alice').id);
    assert.deepEqual(temporaryOnly.grants, []); // No matching model grant.
    assert.deepEqual(temporaryOnly.actions, []);
    const { ticket, effective } = await preview(draft, 200);
    for (const [name, grant] of [['Agent only', 'agent.personal.run'], ['Project member', 'project.read']]) {
      const row = effective.find(r => r.id === view.members.find(m => m.name === name).id);
      assert.ok(row.grants.includes(grant) && !row.grants.includes('project.create'));
      assert.deepEqual(row.actions, []);
    }
    const confirmation = { ticket, revision, confirm: true };
    await read(await sign('admin'), 'admin/apply', 409, confirmation);
    await read(admin, 'admin/apply', 400, { ...confirmation, confirm: false });
    assert.equal(disk().revision, revision);
    console.log('Admin scope, ceilings, two tenants, operator protection, stale drafts, ticket and CSRF refusals passed');

    const operator = await pageFor('Admin');
    await operator.locator('#admin-open').click();
    await operator.locator('#admin-role-group-0').waitFor();
    await operator.keyboard.press('Escape');
    await operator.locator('#admin-open').click();
    await operator.locator('#admin-template').selectOption({ label: 'Chat user' });
    await operator.getByRole('button', { name: 'Add from template' }).click();
    await operator.locator('#admin-role-group-3').fill('custom');
    await operator.locator('.admin-member-card').filter({ hasText: 'Agent only' }).getByText('custom', { exact: true }).click();
    const deny = operator.getByRole('group', { name: 'Denied actions for role employees' });
    await deny.getByText('chat.personal.send', { exact: true }).click();
    await operator.locator('#admin-preview-run').click();
    await operator.locator('#admin-preview').waitFor();
    assert.equal(await operator.locator('#admin-rollback').isDisabled(), true);
    await deny.getByText('chat.personal.send', { exact: true }).click();
    assert.equal(await operator.locator('#admin-apply').isDisabled(), true);
    await deny.getByText('chat.personal.send', { exact: true }).click();
    await operator.locator('#admin-preview-run').click();
    await operator.locator('#admin-preview').waitFor();
    await operator.locator('#admin-preview').scrollIntoViewIfNeeded();
    await operator.screenshot({ path: 'stillroom-admin.png' });
    assert.equal(disk().revision, revision);
    const running = await read(alice, 'conversations', 202, { key: randomUUID(), mode: 'chat', model: 'local', text: 'cancel' });
    const feed = await api(`conversations/${running.id}/events`, alice, { accept: 'text/event-stream' });
    assert.equal(feed.status, 200);
    const stream = feed.text();
    await operator.locator('#admin-apply').click();
    await operator.locator('#login').waitFor();
    await employee.locator('#login').waitFor();
    assert.match(await stream, /"status":"denied"/);
    assert.equal(await employee.locator('#admin-prefs, #admin-prefs-open').count(), 0);
    await employee.close(); await operator.close();
    await read(admin, 'admin/policy', 401);
    await read(alice, 'conversations', 401);
    await read(bob, 'me', 401);
    assert.deepEqual(disk().tenants[1], south);
    assert.equal(disk().revision, revision + 1);
    assert.ok(disk().tenants[0].accounts.find(a => a.subject === 'agent').groups.includes('custom'));
    stale = await sign('alice');
    await read(stale, 'conversations', 403, { key: randomUUID(), mode: 'chat', model: 'local', text: 'denied' });
    await read(stale, 'preferences', 200, { theme: 'light', simple: false });
    assert.ok((await read(stale, 'conversations')).items.some(i => i.id === retained));
    console.log('Browser role, assignment, deny precedence, preview, apply, live stream revocation and retained history passed');
  });
  await run(async () => {
    await read(stale, 'me', 401);
    const token = await sign('admin');
    const view = await read(token, 'admin/policy');
    assert.ok(view.rollback);
    assert.equal(view.revision, revision + 1);
    const operator = await pageFor('Admin');
    await operator.locator('#admin-open').click();
    await operator.locator('#admin-rollback').click();
    await operator.locator('#admin-preview').waitFor();
    await operator.getByRole('button', { name: 'Confirm rollback' }).click();
    await operator.locator('#login').waitFor();
    await read(token, 'admin/policy', 401);
    await operator.close();
    assert.equal(disk().revision, revision + 2);
  });
  await run(async () => {
    const alice = await sign('alice');
    assert.deepEqual(await read(alice, 'preferences'), prefs);
    assert.deepEqual((await read(alice, 'capabilities')).actions, [...chat, personal].sort());
    assert.equal((await read(alice, `conversations/${retained}/history`)).status, 'completed');
    assert.deepEqual(disk().tenants[0].accounts, north.accounts);
    const admin = await sign('admin');
    const restored = await read(admin, 'admin/policy');
    assert.equal(restored.revision, revision + 2);
    assert.equal(restored.rollback, false);
    assert.deepEqual(restored.roles, north.roles.filter(role => role.group !== 'admins'));
    await read(admin, 'admin/preview', 409, { revision: restored.revision, rollback: true });
    const events = readFileSync(path + '.audit', 'utf8').trim().split('\n').map(JSON.parse);
    for (const status of [202, 200, 400]) assert.ok(events.some(e => e.action === 'preferences.update' && e.status === status));
    const audit = await read(admin, 'admin/audit');
    for (const action of ['admin.apply', 'admin.rollback']) assert.ok(audit.entries.some(e => e.action === action && e.status === 204));
    assert.ok(audit.entries.every(e => Object.keys(e).sort().join() === 'action,revision,status,time'));
    assert.ok(!(await read(await sign('auditor'), 'admin/audit')).entries.some(e => e.action === 'admin.apply'));
    const operator = await pageFor('Admin');
    await operator.locator('#admin-open').click();
    await operator.locator('#admin-role-group-0').waitFor();
    policy.revision = disk().revision;
    north.accounts.find(a => a.subject === 'admin').adminApproved = false;
    save();
    await operator.locator('#login').waitFor();
    await operator.locator('#oidc').click();
    await operator.getByRole('link', { name: 'Admin', exact: true }).click();
    await operator.locator('#app').waitFor();
    assert.equal(await operator.locator('#controls button, #admin-dialog').count(), 0);
    await read(await session(operator), 'admin/policy', 403);
    await operator.close();
    assert.deepEqual(errors, []);
    console.log('Restart, explicit rollback, preference snapshot, tenant-redacted audit and admin downgrade passed');
  });
}
