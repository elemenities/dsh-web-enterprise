import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { zstdDecompressSync } from 'node:zlib';
import { exerciseVault } from './product-vault.mjs';

const chat = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send'];
const reader = ['project.list', 'project.read', 'project.chat.run', 'model.local.use'];
const contributor = [...reader, 'project.agent.run', 'tool.format_note.use', 'file.read', 'file.write', 'project.manage'];
const creator = [...contributor, ...chat, 'project.create', 'agent.personal.run', 'settings.personal'];
const prompt = (text, project, mode = 'standard') => ({ key: randomUUID(), mode, text, project });
const reply = (view, value) => ({ ...view.pending, attempt: view.attempt, value });
const last = view => view.messages.at(-1).text;
const role = (group, allow) => ({ group, allow, deny: [] });

export async function exerciseProjects({ run, sign, me, api, origin, policy, save, user, browser, password,
  passwordHash, env, store, fixtureState, audit }) {
  const [north, south] = policy.tenants;
  const local = subject => ({ ...user(subject, [subject]), issuer: 'local', passwordHash });
  north.accounts = [user('alice'), { ...user('admin', ['admins']), adminApproved: true },
    ...['member', 'guest', 'chatonly', 'agent', 'reader', 'files', 'notool', 'nomodel'].map(local)];
  north.enabled = [...creator, 'role.manage'];
  north.roles = [role('employees', creator), role('admins', ['role.manage']), role('member', contributor),
    role('reader', reader), role('files', [...reader, 'file.read']), role('guest', contributor), role('chatonly', chat),
    role('notool', ['agent.personal.run', 'model.local.use']), role('nomodel', ['agent.personal.run', 'tool.format_note.use']),
    role('agent', ['agent.personal.run', 'model.local.use', 'tool.format_note.use'])];
  south.enabled = creator;
  south.roles = [role('employees', creator)];
  save();
  env.DSH_ENTERPRISE_PROJECTS = '1';
  const login = async username => {
    const response = await api('local', '', { origin: origin(), 'x-login': 'local', 'content-type': 'application/json' },
      JSON.stringify({ username, password }));
    assert.equal(response.status, 204);
    return response.headers.getSetCookie().find(c => c.startsWith('__Host-session=')).split(';')[0];
  };
  const request = async (token, path, status = 200, body) => {
    const headers = body ? { origin: origin(), 'content-type': 'application/json', 'x-csrf': (await me(token)).csrf } : {};
    const response = await api(path, token, headers, body && JSON.stringify(body));
    assert.equal(response.status, status, `${path}: expected ${status}, got ${response.status}`);
    if ([204, 401].includes(status)) return;
    assert.match(response.headers.get('cache-control'), /no-store/);
    const value = await response.json();
    if (status >= 400) assert.deepEqual(value, { version: 1, code: ({ 400: 'invalid_request', 403: 'denied',
      404: 'not_found', 409: 'conflict', 413: 'too_large', 503: 'unavailable' })[status], request: response.headers.get('x-request-id') });
    assert.doesNotMatch(JSON.stringify(value), /\/state\/|\/tmp\/|\/Users\/|sessionId|agentPreset|workspace|scrypt|__Host-/i);
    return value;
  };
  const until = async (actor, id, want = 'completed') => {
    const deadline = Date.now() + 18_000;
    for (;;) {
      const view = await request(actor, `work/${id}`);
      if (view.status === want || view.pending?.action === want) return view;
      assert.equal(view.status, 'running', `expected ${want} from native worker, got ${view.status}`);
      assert.ok(Date.now() < deadline, `timed out waiting for ${want}`);
      await delay(120);
    }
  };
  const change = async (actor, id, cmd, status = 200) => request(actor, `projects/${id}`, status,
    { version: (await request(actor, `projects/${id}`)).version, ...cmd });
  const inspect = sql => {
    const db = new DatabaseSync(join(store, 'catalog.sqlite'), { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  let first, second, shared, generated, memberKey, agentId, old, binding;
  const registry = () => JSON.parse(fixtureState(store, binding, ['/usr/bin/cat', '/state/dsh/storages/workspace.json']));
  await run(async () => {
    const owner = await sign('alice'), other = await sign('bob'), admin = await sign('admin');
    const member = await login('member'), outsider = await login('guest'), viewer = await login('reader');
    const plain = await login('chatonly'), agent = await login('agent');
    memberKey = (await me(member)).user;
    for (const actor of [plain, admin, agent]) {
      await request(actor, 'projects', 403);
      await request(actor, 'projects', 403, { name: 'Not permitted' });
      await request(actor, `projects/${randomUUID()}`, 403);
    }
    for (const actor of [plain, admin, member, await login('nomodel'), await login('notool')]) {
      await request(actor, 'work', 403, prompt('not authorized'));
      assert.ok(!(await request(actor, 'capabilities')).actions.includes('agent.personal.run'));
    }
    await request(member, 'projects', 403, { name: 'No creation' });
    for (const key of ['owner', 'path', 'workspace', 'registered', 'instructions']) {
      await request(owner, 'projects', 400, { name: 'Rejected', [key]: 'not trusted' });
    }
    assert.deepEqual(await request(owner, 'projects'), []);
    const created = await request(owner, 'projects', 200, { name: 'Planning' });
    first = created.id;
    second = (await request(owner, 'projects', 200, { name: 'Other' })).id;
    binding = createHash('sha256').update(JSON.stringify(['project', 'north', first])).digest('hex');
    const title = 'Release notes';
    await change(owner, first, { kind: 'rename', name: title });
    const native = registry();
    const [workspace] = native.global.workspaceIds;
    assert.equal(native.tables.workspaces[workspace].title, title);
    assert.equal(native.tables.workspaces[workspace].path, '/state/work');
    assert.notEqual(workspace, first);
    await change(owner, first, { kind: 'member', user: (await me(other)).user, add: true }, 404);
    for (const id of [first, second]) await change(owner, id, { kind: 'member', user: memberKey, add: true });
    await change(owner, first, { kind: 'member', user: (await me(viewer)).user, add: true });
    await change(owner, first, { kind: 'member', user: (await me(await login('files'))).user, add: true });
    await change(member, first, { kind: 'archive', archived: true }, 403);
    for (const actor of [other, outsider]) {
      assert.deepEqual(await request(actor, 'projects'), []);
      await request(actor, `projects/${first}`, 404);
      await request(actor, 'work', 404, prompt('not authorized', first));
    }
    await request(viewer, `projects/${first}/files`, 403);
    await request(viewer, 'work', 403, prompt('no Agent', first));
    await exerciseVault({ request, owner, member, outsider, first, second });
    console.log('Projects: native registration, tenant and owner checks, versioned text vault and quotas passed');

    const input = prompt('Project text', first, 'chat');
    const receipt = await request(owner, 'work', 202, input);
    shared = receipt.id;
    assert.deepEqual(await request(owner, 'work', 202, input), receipt);
    await request(owner, 'work', 409, { ...input, text: 'different' });
    assert.equal(last(await until(owner, shared)), 'reply:Project text');
    assert.equal(last(await request(viewer, `work/${shared}`)), 'reply:Project text');
    await request(member, `work/${shared}/messages`, 403, prompt('wrong writer', first, 'chat'));
    await request(owner, `work/${shared}/messages`, 409, prompt('change mode', first));
    await request(owner, `work/${shared}/messages`, 409, prompt('change scope', second, 'chat'));
    await request(owner, `conversations/${shared}/history`, 404);
    for (const actor of [other, outsider]) await request(actor, `work/${shared}`, 404);
    const next = await request(member, 'work', 202, prompt('note: Mixed', first));
    const base = `work/${next.id}`;
    const q = await until(member, next.id, 'question');
    assert.deepEqual((await request(member, base)).pending, q.pending);
    assert.equal((await request(owner, base)).pending, null);
    await request(viewer, base, 403);
    await request(owner, `${base}/answer`, 403, reply(q, 'upper'));
    await request(owner, `${base}/cancel`, 403, { attempt: next.attempt });
    await request(member, `${base}/answer`, 409, { ...reply(q, 'upper'), attempt: randomUUID() });
    await request(member, `${base}/answer`, 400, reply(q, 'allow'));
    await request(member, `${base}/answer`, 204, reply(q, 'upper'));
    await request(member, `${base}/answer`, 409, reply(q, 'upper'));
    const approval = await until(member, next.id, 'approval');
    await request(owner, `${base}/answer`, 403, reply(approval, 'allow'));
    await request(member, `${base}/answer`, 409, { ...reply(approval, 'allow'), request: q.pending.request });
    await request(owner, 'work', 409, prompt('competing', first, 'chat'));
    await request(owner, `work/${shared}`, 409);
    await change(owner, first, { kind: 'archive', archived: true }, 409);
    const { version } = await request(owner, `projects/${first}`);
    await request(owner, `projects/${first}/files`, 409, { name: 'busy.txt', text: 'x', version });
    await request(member, `${base}/answer`, 204, reply(approval, 'allow'));
    await request(member, `${base}/answer`, 409, reply(approval, 'allow'));
    assert.equal(last(await until(member, next.id)), 'reply:MIXED');
    const exportNote = { version, conversation: next.id, attempt: next.attempt, name: 'formatted.txt' };
    await request(member, `projects/${second}/artifacts`, 409, exportNote);
    await request(member, `projects/${first}/artifacts`, 204, exportNote);
    [generated] = await request(owner, `projects/${first}/files`);
    assert.ok(generated.artifact);
    assert.equal((await request(owner, `projects/${first}/files/${generated.id}`)).text, 'reply:MIXED');
    // Both cold reads would mount the same project store. The losing
    // request must be fenced before a second worker is launched.
    const concurrent = await Promise.all([api(`work/${shared}`, owner), api(base, member)]);
    assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
    for (const response of concurrent) {
      const view = await response.json();
      if (response.status === 409) assert.equal(view.code, 'conflict');
      else assert.equal(last(view), response === concurrent[0] ? 'reply:Project text' : 'reply:MIXED');
    }
    const sessions = registry().tables.workspaces[workspace].sessionIds;
    assert.equal(sessions.length, 2);
    assert.deepEqual(sessions.sort(), inspect('SELECT session FROM work').map(r => r.session).sort());
    const logs = fixtureState(store, binding, ['/usr/bin/find', '/state/dsh/sessions', '-name', 'session.v4.jsonl.zstd'])
      .toString().trim().split('\n').map(file => zstdDecompressSync(fixtureState(store, binding, ['/usr/bin/cat', file]))
        .toString().trimEnd().split('\n').map(JSON.parse));
    assert.deepEqual(logs.map(([h]) => h.agentPreset).sort(), ['chat', 'standard']);
    for (const [header, ...events] of logs) {
      assert.equal(header.cwd, '/state/work');
      const tools = events.filter(e => e.type === 'tool/call').map(e => e.data.name);
      assert.deepEqual(tools, header.agentPreset === 'chat' ? [] : ['format_note']);
      assert.equal(events.some(e => e.type === 'approval/asked'), header.agentPreset === 'standard');
    }
    console.log('Projects: two native sessions, one workspace, sole writer, scoped answers and explicit artifact passed');

    const start = async text => (await request(agent, 'work', 202, prompt(text))).id;
    agentId = await start('note: Decline');
    const respond = async (id, view, value, status = 204) => request(agent, `work/${id}/answer`, status, reply(view, value));
    await respond(agentId, await until(agent, agentId, 'question'), 'lower');
    await respond(agentId, await until(agent, agentId, 'approval'), 'deny');
    assert.equal(last(await until(agent, agentId)), 'reply:Note declined');
    await request(owner, `work/${agentId}`, 404);
    await request(agent, `work/${agentId}/messages`, 202, prompt('delegate'));
    assert.equal(last(await until(agent, agentId)), 'reply:Tool refused');
    const stopped = await start('note: Cancel');
    await respond(stopped, await until(agent, stopped, 'question'), 'upper');
    const pending = await until(agent, stopped, 'approval');
    await request(agent, `work/${stopped}/cancel`, 204, { attempt: pending.attempt });
    assert.equal((await until(agent, stopped, 'aborted')).pending, null);
    await respond(stopped, pending, 'allow', 409);
    const expired = await start('note: Timeout');
    const question = await until(agent, expired, 'question');
    const lapse = await start('note: Late');
    await respond(lapse, await until(agent, lapse, 'question'), 'lower');
    const expiredApproval = await until(agent, lapse, 'approval');
    await Promise.all([until(agent, expired, 'aborted'), until(agent, lapse, 'aborted')]);
    await respond(expired, question, 'lower', 409);
    await respond(lapse, expiredApproval, 'allow', 409);
    for (const route of ['subagents', 'mcp', 'skills', 'terminal', 'tools', 'temporary']) await request(owner, route, 403);
    await request(owner, 'work', 400, { ...prompt('no side effects'), tool: 'shell' });
    console.log('Standard: personal Agent without Projects, denial, child refusal, Stop and both interaction deadlines passed');

    const held = await request(member, 'work', 202, prompt('note: revoke', first));
    const choice = await until(member, held.id, 'question');
    await request(member, `work/${held.id}/answer`, 204, reply(choice, 'upper'));
    const waiting = await until(member, held.id, 'approval');
    await change(owner, first, { kind: 'member', user: memberKey, add: false });
    await request(member, `work/${held.id}/answer`, 404, reply(waiting, 'allow'));
    await request(member, `projects/${first}/files/${generated.id}`, 404);
    await request(member, `work/${shared}`, 404);
    assert.equal((await until(owner, held.id, 'failed')).pending, null);
    await change(owner, first, { kind: 'member', user: memberKey, add: true });
    await request(member, `work/${held.id}/answer`, 409, reply(waiting, 'allow'));
    assert.equal((await request(member, `projects/${first}/files`)).length, 1);
    console.log('Projects: membership loss during approval, stale response and download denial, lease recovery passed');
    old = owner;
  });

  await run(async () => {
    const errors = [];
    const open = async (name, local = true, mobile = false) => {
      const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 800 } });
      page.setDefaultTimeout(12_000);
      page.on('pageerror', e => errors.push(e.name));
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
    const session = async page => '__Host-session=' + (await page.context().cookies(origin())).find(c => c.name === '__Host-session').value;
    for (const [name, local] of [['chatonly', true], ['Admin', false]]) {
      const page = await open(name, local);
      assert.equal(await page.locator('#work-controls button, #project-work').count(), 0);
      await request(await session(page), `projects/${first}`, 403);
      await page.close();
    }
    const guest = await open('guest');
    await guest.locator('#project-empty').waitFor();
    assert.equal(await guest.locator('#project-list button').count(), 0);
    await request(await session(guest), `projects/${first}`, 404);
    await guest.close();
    const files = await open('files');
    await files.getByRole('button', { name: 'Files for Release notes' }).click();
    await files.locator(`#project-file-${generated.id}`).click();
    await files.locator('#project-files pre').filter({ hasText: 'reply:MIXED' }).waitFor();
    assert.equal(await files.locator('#project-new-agent:visible, #project-upload-name, #project-mode:visible').count(), 0);
    await files.close();
    const send = async (page, text) => {
      await page.locator('#project-message').fill(text);
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/v1/work') && r.request().method() === 'POST'),
        page.locator('#project-message').press('Enter'),
      ]);
      assert.equal(response.status(), 202);
      return response.json();
    };
    const done = (page, text) => page.locator('#project-transcript article.assistant:not(.draft)').filter({ hasText: text }).waitFor();
    const agent = await open('agent');
    assert.equal(await agent.locator('#project-nav:visible, #new-chat:visible').count(), 0);
    await agent.locator('#project-new-agent').click();
    await send(agent, 'Independent');
    await done(agent, 'reply:Independent');
    await agent.locator('#project-new-agent').click();
    const cancel = await send(agent, 'note: Stop');
    await agent.locator('#project-answer-upper').waitFor();
    await agent.keyboard.press('Escape');
    await agent.locator('#project-status').filter({ hasText: 'Stopped.' }).waitFor();
    assert.equal((await request(await session(agent), `work/${cancel.id}`)).status, 'aborted');
    await agent.close();

    const owner = await open('Alice', false);
    const ownerToken = await session(owner);
    await owner.locator('#admin-prefs-open').click();
    await owner.locator('#admin-simple').check();
    await owner.locator('#admin-preferences-save').click();
    await owner.locator('html[data-simple]').waitFor();
    assert.ok(!await owner.locator('#project-new').isVisible());
    await owner.locator('#admin-simple').uncheck();
    await owner.locator('#admin-preferences-save').click();
    await owner.locator('html[data-simple]').waitFor({ state: 'detached' });
    await owner.keyboard.press('Escape');
    await owner.locator('#project-new').click();
    await owner.locator('#project-create-name').fill('Browser project');
    await owner.locator('#project-create-name').press('Enter');
    await owner.locator('#project-context').filter({ hasText: 'Browser project' }).waitFor();
    await owner.locator('#project-manage-open').click();
    await owner.locator('#project-manage-member').fill(memberKey);
    await owner.locator('#project-manage-add').click();
    await owner.locator('#project-manage-members').getByText(memberKey, { exact: true }).waitFor();
    await owner.keyboard.press('Escape');
    assert.equal(await owner.locator('#project-mode').inputValue(), 'chat');
    await send(owner, 'Shared conversation');
    await done(owner, 'reply:Shared conversation');
    assert.equal(await owner.locator('#project-mode').isDisabled(), true);
    assert.equal(await owner.locator('#project-files-open:visible, #project-artifact:visible, #project-tools input:visible').count(), 0);
    await owner.screenshot({ path: 'stillroom-project.png' });
    await owner.locator('#project-new-chat').click();
    const submitted = owner.waitForRequest(r => r.url().endsWith('/api/v1/conversations') && r.method() === 'POST');
    await owner.locator('#message').fill('Personal reset');
    await owner.locator('#message').press('Enter');
    const personal = (await submitted).postDataJSON();
    assert.equal(personal.mode, 'chat');
    assert.ok(!Object.hasOwn(personal, 'project'));
    await owner.locator('#transcript article.assistant:not(.draft)').filter({ hasText: 'reply:Personal reset' }).waitFor();
    const member = await open('member', true, true);
    const token = await session(member);
    const select = async name => {
      await member.locator('#menu').click();
      await member.getByRole('button', { name, exact: true }).click();
      await member.locator('#project-context').filter({ hasText: name }).waitFor();
    };
    await select('Browser project');
    assert.equal(await member.locator('#project-new:visible, #project-manage-open:visible').count(), 0);
    const mine = (await request(ownerToken, 'projects')).find(p => p.name === 'Browser project');
    await change(ownerToken, mine.id, { kind: 'member', user: memberKey, add: false });
    const rejected = member.waitForResponse(r => r.url().endsWith('/api/v1/work') && r.request().method() === 'POST');
    await member.locator('#project-message').fill('stale');
    await member.locator('#project-message').press('Enter');
    assert.equal((await rejected).status(), 404);
    await request(token, `projects/${mine.id}/work`, 404);
    await member.reload();
    await select('Release notes');
    await member.locator('#work-history').selectOption(shared);
    await done(member, 'reply:Project text');
    assert.ok(await member.locator('#project-message').isDisabled());
    await member.locator('#work-history').selectOption('');
    await member.locator('#project-mode').selectOption('standard');
    await member.locator('#project-files-open').click();
    await member.locator(`#project-file-${generated.id}`).click();
    await member.locator('#project-files pre').filter({ hasText: 'reply:MIXED' }).waitFor();
    await member.keyboard.press('Escape');
    await send(member, 'note: Browser');
    await member.locator('#project-answer-upper').waitFor();
    await member.locator('#project-answer-upper').press('Space');
    await member.locator('#project-answer-allow').waitFor();
    await member.screenshot({ path: 'stillroom-approval.png' });
    await member.locator('#project-answer-allow').press('Enter');
    await done(member, 'reply:BROWSER');
    assert.ok(await member.locator('#project-mode').isDisabled());
    await member.locator('#project-artifact').click();
    await member.locator('#project-status').filter({ hasText: /saved/i }).waitFor();
    assert.equal((await request(ownerToken, `projects/${first}/files`)).length, 2);
    const followup = member.waitForResponse(r => r.url().endsWith('/messages') && r.request().method() === 'POST');
    await member.locator('#project-message').fill('note: Downgrade');
    await member.locator('#project-message').press('Enter');
    const held = await (await followup).json();
    await member.locator('#project-answer-lower').waitFor();
    await member.locator('#project-answer-lower').press('Space');
    await member.locator('#project-answer-deny').waitFor();
    const pending = await request(token, `work/${held.id}`);
    assert.equal(pending.pending.action, 'approval');
    const csrf = (await me(token)).csrf;
    const memberRole = north.roles.find(r => r.group === 'member');
    memberRole.allow = reader;
    save();
    await member.locator('#login').waitFor();
    assert.equal(await member.locator('#work-answer, #project-work').count(), 0);
    assert.equal((await api(`work/${held.id}/answer`, token, { origin: origin(), 'x-csrf': csrf,
      'content-type': 'application/json' }, JSON.stringify(reply(pending, 'allow')))).status, 401);
    const reduced = await login('member');
    await request(reduced, `work/${held.id}`, 403);
    await request(reduced, `work/${held.id}/answer`, 403, reply(pending, 'allow'));
    await request(reduced, `projects/${first}/files`, 403);
    assert.ok((await request(reduced, `projects/${first}/work`)).every(entry => entry.mode === 'chat'));
    await until(await sign('alice'), held.id, 'failed');
    memberRole.allow = contributor;
    save();
    await member.close();
    await owner.close();
    assert.deepEqual(errors, []);
    console.log('Browser Projects: creator, member, outsider, Chat-only, Agent-only, admin, stale tab, mobile approval, role downgrade and personal reset passed');
  });
  delete env.DSH_ENTERPRISE_PROJECTS;
  await run(async () => {
    await request(old, 'me', 401);
    const owner = await sign('alice');
    for (const route of ['projects', `projects/${first}/files`, `work/${shared}`, 'work']) await request(owner, route, 403);
    assert.ok((await request(owner, 'conversations')).items.length);
    assert.ok(!(await request(owner, 'capabilities')).actions.some(a => /project|agent|file/.test(a)));
  });
  env.DSH_ENTERPRISE_PROJECTS = '1';
  await run(async () => {
    const owner = await sign('alice'), member = await login('member');
    assert.ok((await request(owner, `projects/${first}`)).members.includes(memberKey));
    assert.equal(last(await request(member, `work/${shared}`)), 'reply:Project text');
    assert.equal(last(await request(await login('agent'), `work/${agentId}`)), 'reply:Tool refused');
    const download = `projects/${first}/files/${generated.id}`;
    assert.equal((await request(member, download)).text, 'reply:MIXED');
    const path = '/state/dsh/storages/workspace.json';
    fixtureState(store, binding, ['/usr/bin/mv', path, path + '.held'], true);
    try { await request(owner, `work/${shared}`, 503); }
    finally { fixtureState(store, binding, ['/usr/bin/mv', path + '.held', path], true); }
    await change(owner, first, { kind: 'delete', confirm: first }, 409);
    await change(owner, first, { kind: 'unregister', confirm: first }, 409);
    await change(owner, first, { kind: 'archive', archived: true });
    await request(owner, 'work', 409, prompt('retired', first, 'chat'));
    await change(owner, first, { kind: 'unregister', confirm: randomUUID() }, 400);
    await change(owner, first, { kind: 'unregister', confirm: first });
    assert.deepEqual(registry().global.workspaceIds, []);
    assert.equal(last(await request(member, `work/${shared}`)), 'reply:Project text');
    assert.equal((await request(member, download)).text, 'reply:MIXED');
    await change(owner, first, { kind: 'delete', confirm: first });
    await request(member, download, 404);
    await request(owner, `work/${shared}`, 404);
    assert.ok((await request(member, 'projects')).some(p => p.id === second));
    assert.doesNotMatch(readFileSync(audit, 'utf8'), /Mixed|Project text|formatted\.txt|Release notes/);
    console.log('Projects: disable, restart, authorized reopen, missing registry refusal, archive, unregister and deletion passed');
  });
  delete env.DSH_ENTERPRISE_PROJECTS;
}
