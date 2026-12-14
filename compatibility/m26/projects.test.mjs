// M26.C/D API acceptance on the real pinned-runtime lab: managed project
// lifecycle, membership, shared history, files and cross-tenant isolation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { prompt, signIn, terminal } from '../m25/client.mjs';
import { scenario } from './fixtures.mjs';

const list = '/conversations';
const projectChat = (project, text) => ({ ...prompt(text), mode: 'chat', project });
const texts = state => state.messages.map(m => m.text);
const rowOf = (lab, id) => lab.db.prepare('SELECT name,workspace,archived FROM projects WHERE id=?').get(id);
const projectOf = (items, id) => items.find(p => p.id === id);

test('creation, membership, chat-only mode gates and cross-tenant isolation', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  const mate = await signIn(lab, 'mate');
  const reader = await signIn(lab, 'reader');
  const guest = await signIn(lab, 'guest');
  const bob = await signIn(lab, 'bob');
  const admin = await signIn(lab, 'admin');
  const id = (await dev.api('/projects', 'POST', { name: 'Roadmap' })).id;
  const base = `/projects/${id}`;
  assert.deepEqual(await dev.api('/capabilities'), { personalChat: true, search: true, create: true, send: true,
    update: true, delete: true, models: [{ id: 'local', name: 'Local test model' }], modes: ['chat', 'standard'],
    temporaryChat: false, personalAgent: true, projects: true, createProject: true });
  for (const [actor, name] of [[mate, 'mate'], [reader, 'reader'], [guest, 'guest']]) {
    const caps = await actor.api('/capabilities');
    assert.equal(caps.projects, true, name);
    assert.equal(caps.createProject, false, name);
    assert.deepEqual(caps.modes, ['chat'], name);
  }
  assert.equal((await bob.api('/capabilities')).projects, false, 'other tenant has no project policy');
  assert.equal((await bob.api('/capabilities')).createProject, false);
  assert.notEqual(dev.me.member, 'dev');
  assert.deepEqual(await dev.api('/projects').then(r => r.items), [{ id, name: 'Roadmap', manage: true,
    files: true, upload: true, modes: ['chat', 'standard'], archived: false, registered: true }]);
  for (const actor of [mate, reader, guest]) assert.deepEqual((await actor.api('/projects')).items, []);
  await bob.api('/projects', 'GET', undefined, 403);
  const foreign = lab.db.prepare("SELECT user FROM principals WHERE subject='bob'").get();
  await dev.api(base + '/members', 'POST', { member: foreign.user, active: true }, 404);
  for (const [actor, status] of [[guest, 404], [bob, 403], [admin, 403]]) {
    await actor.api(base + '/members', 'GET', undefined, status);
    await actor.api(base + '/files', 'GET', undefined, status);
    await actor.api(list + `?project=${id}`, 'GET', undefined, status);
    await actor.api(list, 'POST', projectChat(id, 'intrude'), status);
  }
  for (const actor of [mate, reader]) await dev.api(base + '/members', 'POST', { member: actor.me.member, active: true });
  // Assigned member without creation rights: denied create and manage.
  await mate.api('/projects', 'POST', { name: 'intrusion' }, 403);
  await mate.api(base, 'PATCH', { archived: true }, 403);
  await mate.api(base + '/members', 'GET', undefined, 403);
  await mate.api(base + '/members', 'POST', { member: randomUUID(), active: false }, 403);
  // Files need file.read/file.write; a chat-only project grants neither.
  await reader.api(base + '/files', 'GET', undefined, 403);
  await reader.api(base + '/files', 'POST', { name: 'x.txt', text: 'x' }, 403);
  // Project Chat without files and without Standard.
  const first = await dev.api(list, 'POST', projectChat(id, 'plan the quarter'));
  await terminal(dev, first.id);
  await admin.api(`${list}/${first.id}/history`, 'GET', undefined, 403);
  await admin.api(`${list}/${first.id}/events`, 'GET', undefined, 403);
  const second = await reader.api(list, 'POST', projectChat(id, 'review the plan'));
  await terminal(reader, second.id);
  await reader.api(list, 'POST', { ...prompt('escalate'), mode: 'standard', project: id }, 403);
  // Shared history: both members see both turns, only the sole owner writes.
  const history = await dev.api(`${list}/${first.id}/history`);
  assert.deepEqual(texts(history), ['plan the quarter', 'reply:plan the quarter']);
  assert.deepEqual(texts(await reader.api(`${list}/${first.id}/history`)), texts(history));
  assert.deepEqual(await dev.api(`${list}?project=${id}`).then(r => r.items.map(i => i.id).sort()),
    [first.id, second.id].sort());
  assert.deepEqual(await mate.api(`${list}?project=${id}`).then(r => r.items.map(i => i.mine)), [false, false]);
  await dev.api(`${list}/${first.id}/messages`, 'POST', prompt('cannot move'), 409);
  await reader.api(`${list}/${first.id}/messages`, 'POST', projectChat(id, 'not owner'), 404);
  assert.deepEqual((await dev.api(list)).items, []);
  const project = lab.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
  const box = lab.supervisor.find({ tenant: 'north' }, { store: project.store, project: id });
  const manager = await box.launch({ workspace: project.workspace, manage: true });
  const native = await manager.call('workspace');
  assert.equal(native.id, project.workspace);
  assert.deepEqual(native.sessions.slice().sort(), lab.db.prepare('SELECT native FROM conversations ORDER BY native').all().map(r => r.native));
  await assert.rejects(manager.call('create', { preset: 'chat' }), /refused/);
  await manager.stop();
  const restore = box.detachRegistry();
  await dev.api(`${list}/${first.id}/history`, 'GET', undefined, 503);
  restore();
  await dev.api(`${list}/${second.id}`, 'PATCH', { title: 'not mine' }, 404);
  await dev.api(`${list}/${second.id}`, 'DELETE', {}, 404);
  // Guest without membership is invisible; adding and revoking is manage-only.
  assert.equal((await dev.api(base + '/members')).items.length, 2);
  await dev.api(base + '/members', 'POST', { member: randomUUID(), active: true }, 404);
  await dev.api(base + '/members', 'POST', { member: dev.me.member, active: true }, 404);
  await dev.api(base + '/members', 'POST', { member: guest.me.member, active: true });
  assert.ok((await dev.api(base + '/members')).items.some(item => item.member === guest.me.member));
  assert.deepEqual((await guest.api('/projects')).items.map(p => p.id), [id]);
  await dev.api(base + '/members', 'POST', { member: guest.me.member, active: false });
  await guest.api(`${list}/${first.id}/history`, 'GET', undefined, 404);
  await guest.api(list + `?project=${id}`, 'GET', undefined, 404);
  assert.deepEqual(await guest.api('/projects').then(r => r.items), []);
});

test('file scope: upload, download, delete rules and project boundaries', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  const mate = await signIn(lab, 'mate');
  const reader = await signIn(lab, 'reader');
  const a = (await dev.api('/projects', 'POST', { name: 'Alpha' })).id;
  const b = (await dev.api('/projects', 'POST', { name: 'Beta' })).id;
  await dev.api(`/projects/${a}/members`, 'POST', { member: mate.me.member, active: true });
  await dev.api(`/projects/${a}/members`, 'POST', { member: reader.me.member, active: true });
  const files = id => `/projects/${id}/files`;
  const owner = await dev.api(files(a), 'POST', { name: 'owner.txt', text: 'owner bytes' });
  const shared = await mate.api(files(a), 'POST', { name: 'shared.txt', text: 'hello 世界' });
  await reader.api(files(a), 'POST', { name: 'x.txt', text: 'x' }, 403);
  await mate.api(files(b), 'POST', { name: 'x.txt', text: 'x' }, 404);
  assert.deepEqual(await mate.api(files(a), 'GET').then(r => r.items.find(f => f.id === shared.id)),
    { id: shared.id, name: 'shared.txt', bytes: 12, artifact: false, canDelete: true });
  assert.deepEqual(await dev.api(files(a), 'GET').then(r => r.items.find(f => f.id === owner.id)),
    { id: owner.id, name: 'owner.txt', bytes: 11, artifact: false, canDelete: true });
  // Download respects the same project scope; cross-project ids are 404.
  assert.deepEqual(await mate.api(`${files(a)}/${shared.id}`), { name: 'shared.txt', text: 'hello 世界' });
  await dev.api(`${files(b)}/${owner.id}`, 'GET', undefined, 404);
  assert.equal((await mate.api(files(a))).items.find(f => f.id === owner.id).canDelete, false);
  await reader.api(files(a), 'GET', undefined, 403);
  await reader.api(`${files(a)}/${shared.id}`, 'GET', undefined, 403);
  await reader.api(`${files(a)}/${shared.id}`, 'DELETE', {}, 403);
  await reader.api(files(a), 'POST', { name: 'x.txt', text: 'x' }, 403);
  // Only the uploader or an owner holding project.manage may delete.
  await mate.api(`${files(a)}/${owner.id}`, 'DELETE', {}, 403);
  await mate.api(`${files(a)}/${shared.id}`, 'DELETE', {});
  await mate.api(`${files(a)}/${shared.id}`, 'DELETE', {}, 404);
  await dev.api(files(a), 'POST', { name: '../evil.txt', text: 'x' }, 400);
  for (const extra of [{ symlink: 'target' }, { path: '../other' }, { artifact: true }, { archive: true }]) {
    await dev.api(files(a), 'POST', { name: 'plain.txt', text: 'x', ...extra }, 400);
  }
  await dev.api(files(a), 'POST', { name: 'plain.txt', text: 'x'.repeat(8193) }, 400);
  assert.deepEqual((await dev.api(files(a), 'GET')).items.map(f => f.name), ['owner.txt']);
  // Beta keeps its own isolated store.
  assert.deepEqual((await dev.api(files(b), 'GET')).items, []);
});

test('rename, restart, archive and unregister as distinct effects', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  const id = (await dev.api('/projects', 'POST', { name: 'Archive Me' })).id;
  const base = `/projects/${id}`;
  const session = await dev.api(list, 'POST', projectChat(id, 'keep me'));
  await terminal(dev, session.id);
  const saved = await dev.api(`${base}/files`, 'POST', { name: 'evidence.txt', text: 'keep both' });
  await dev.api(base, 'PATCH', { name: 'Renamed' });
  assert.equal(rowOf(lab, id).name, 'Renamed');
  assert.equal(projectOf((await dev.api('/projects')).items, id).name, 'Renamed');
  // Restart preserves the registry, history and files.
  await lab.restart();
  const returning = await signIn(lab, 'dev');
  assert.equal(rowOf(lab, id).name, 'Renamed');
  assert.deepEqual(texts(await returning.api(`${list}/${session.id}/history`)), ['keep me', 'reply:keep me']);
  assert.equal(projectOf((await returning.api('/projects')).items, id).registered, true);
  assert.deepEqual((await returning.api(`${base}/files`, 'GET')).items.map(f => f.id), [saved.id]);
  // Archive closes writes and uploads but preserves history and files.
  await returning.api(base, 'PATCH', { archived: true });
  assert.equal(rowOf(lab, id).archived, 1);
  const archived = projectOf((await returning.api('/projects')).items, id);
  assert.deepEqual(archived.modes, []);
  assert.equal(archived.upload, false);
  await returning.api(list, 'POST', projectChat(id, 'closed'), 409);
  await returning.api(`${base}/files/${saved.id}`, 'DELETE', {}, 403);
  assert.deepEqual(texts(await returning.api(`${list}/${session.id}/history`)), ['keep me', 'reply:keep me']);
  // Unregister requires archive first, then retires the workspace only.
  await returning.api(base, 'PATCH', { archived: false });
  assert.deepEqual(projectOf((await returning.api('/projects')).items, id).modes, ['chat', 'standard']);
  await returning.api(base, 'PATCH', { unregister: true }, 409);
  await returning.api(base, 'PATCH', { archived: true });
  await returning.api(base, 'PATCH', { unregister: true });
  const retired = rowOf(lab, id);
  assert.equal(retired.workspace, null, 'unregister clears the native workspace');
  assert.equal(retired.archived, 1);
  const after = projectOf((await returning.api('/projects')).items, id);
  assert.equal(after.registered, false);
  assert.deepEqual(texts(await returning.api(`${list}/${session.id}/history`)), ['keep me', 'reply:keep me']);
  assert.deepEqual((await returning.api(`${base}/files`, 'GET')).items.map(f => f.id), [saved.id]);
  await returning.api(base, 'PATCH', { archived: false }, 409);
  await returning.api(`${base}/files`, 'POST', { name: 'again.txt', text: 'still here' }, 403);
  await returning.api(`${list}/${session.id}`, 'DELETE', {});
  await returning.api(`${list}/${session.id}/history`, 'GET', undefined, 404);
  assert.equal((await returning.api(`${base}/files/${saved.id}`)).text, 'keep both');
});

test('uncertain native registration remains isolated and counts against the owner limit after restart', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  lab.db.exec(`CREATE TRIGGER fail_publish BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  await dev.api('/projects', 'POST', { name: 'Interrupted' }, 503);
  const pending = lab.db.prepare('SELECT project,store,action FROM registry_changes').get();
  assert.equal(pending.action, 'register');
  await lab.restart();
  const actor = await signIn(lab, 'dev');
  assert.deepEqual((await actor.api('/projects')).items, []);
  await actor.api(list, 'POST', projectChat(pending.project, 'unpublished'), 404);
  // Metadata-only capacity fixture: avoid launching seven redundant workers.
  lab.db.exec('DROP TRIGGER fail_publish');
  for (let i = 0; i < 7; ++i) {
    lab.db.prepare('INSERT INTO projects(id,tenant,owner,name,store,workspace) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), 'north', actor.me.member, 'full', randomUUID(), randomUUID());
  }
  await actor.api('/projects', 'POST', { name: 'Too many' }, 429);
  assert.equal(lab.supervisor.size, 1);
});

test('failed publish after native unregister blocks all access to the uncertain mapping', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  const { id } = await dev.api('/projects', 'POST', { name: 'Held' });
  const base = `/projects/${id}`;
  await dev.api(base + '/files', 'POST', { name: 'held.txt', text: 'held' });
  await dev.api(base, 'PATCH', { archived: true });
  lab.db.exec(`CREATE TRIGGER fail_publish BEFORE UPDATE OF workspace ON projects BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  await dev.api(base, 'PATCH', { unregister: true }, 503);
  await lab.restart();
  const actor = await signIn(lab, 'dev');
  assert.equal(lab.db.prepare('SELECT action FROM registry_changes WHERE project=?').get(id).action, 'unregister');
  await actor.api(base + '/files', 'GET', undefined, 404);
  await actor.api(base, 'PATCH', { archived: false }, 404);
  assert.deepEqual((await actor.api('/projects')).items, []);
});

test('owner Standard turn is chat-mode gated; no session is created', async t => {
  const lab = await scenario(t);
  const dev = await signIn(lab, 'dev');
  const id = (await dev.api('/projects', 'POST', { name: 'Notes' })).id;
  lab.directory.change(lab.provider.issuer, 'dev', { denied: ['tool:note'] });
  const reissued = await signIn(lab, 'dev', dev.cookie);
  const caps = await reissued.api('/capabilities');
  assert.deepEqual(caps.modes, ['chat']);
  assert.equal(caps.personalAgent, false);
  await reissued.api(list, 'POST', { ...prompt('note: remember this'), mode: 'standard', project: id }, 403);
  assert.deepEqual(await reissued.api(list), { items: [], next: null }, 'refusal leaves no residue');
  await reissued.api(list, 'POST', { ...prompt('note: remember this'), mode: 'standard' }, 403);
});
