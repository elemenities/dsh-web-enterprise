import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { prompt, signIn, stream, terminal, until } from '../m25/client.mjs';
import { managedLab } from './fixtures.mjs';

const list = '/conversations';
async function change(admin, edit) {
  const { policy, revision } = await admin.api('/admin/policy');
  edit(policy);
  const { ticket } = await admin.api('/admin/preview', 'POST', { policy, revision });
  return admin.api('/admin/apply', 'POST', { revision, ticket, confirm: true });
}

test('policy revision revokes an active approval, a shared read and a temporary stream without deleting data', async t => {
  const lab = await managedLab(t);
  const dev = await signIn(lab, 'dev'), mate = await signIn(lab, 'mate'), admin = await signIn(lab, 'admin');
  const { id: project } = await dev.api('/projects', 'POST', { name: 'Shared notes' });
  const path = `/projects/${project}`;
  await dev.api(path + '/members', 'POST', { member: mate.me.member, active: true });
  const { id: artifact } = await dev.api(path + '/files', 'POST', { name: 'keep.txt', text: 'retained' });
  assert.equal((await mate.api(`${path}/files/${artifact}`)).text, 'retained');
  await admin.api(`${path}/files/${artifact}`, 'GET', undefined, 403);
  const { id } = await dev.api(list, 'POST', { ...prompt('note: approved only'), mode: 'standard', project });
  const run = lab.chat.live(id);
  const feed = stream(await dev.raw(`${list}/${id}/events`));
  const ask = await until(feed, state => state.pending?.kind === 'question');
  const answer = (state, value) => ({ attempt: state.attempt, kind: state.pending.kind, request: state.pending.request, value });
  await dev.api(`${list}/${id}/answer`, 'POST', answer(ask, 'upper'));
  const approval = await until(feed, state => state.pending?.kind === 'approval');
  const { id: room } = await dev.api('/temporary', 'POST', {});
  const events = stream(await dev.raw(`/temporary/${room}/events`));
  assert.equal((await events.next()).value.status, 'ready');
  await change(admin, policy => { policy.connector = 'disabled'; policy.groups = []; });
  assert.equal((await feed.next()).value.status, 'denied');
  assert.equal((await events.next()).value.status, 'ended');
  await dev.api(`${list}/${id}/answer`, 'POST', answer(approval, 'allow'), 403);
  await mate.api(`${path}/files/${artifact}`, 'GET', undefined, 403);
  await run.worker.closed;
  await run.ending;
  const fresh = await signIn(lab, 'dev');
  assert.equal((await fresh.api('/capabilities')).personalAgent, false);
  await fresh.api(list, 'POST', { ...prompt('not allowed'), mode: 'standard' }, 403);
  assert.equal((await fresh.api(path + '/files')).items.length, 1);
  assert.equal((await (await signIn(lab, 'mate')).api('/capabilities')).projects, false);
  const { revision } = await admin.api('/admin/policy');
  const { ticket } = await admin.api('/admin/preview', 'POST', { revision, rollback: true });
  await admin.api('/admin/apply', 'POST', { revision, ticket, confirm: true });
  await fresh.api('/projects', 'GET', undefined, 403);
  await lab.restart();
  const restored = await signIn(lab, 'mate');
  assert.equal((await restored.api(`${path}/files/${artifact}`)).text, 'retained');
  assert.equal((await restored.api('/projects')).items[0].id, project);
});

test('same-tenant competing admissions respect quotas; cancellation drains and another tenant stays independent', async t => {
  const lab = await managedLab(t, { workerLimit: 2 });
  const admin = await signIn(lab, 'admin');
  await change(admin, policy => { policy.turnLimit = 1; });
  const dev = await signIn(lab, 'dev'), alice = await signIn(lab), south = await signIn(lab, 'southadmin');
  const competing = await Promise.all([dev, alice].map(a => a.raw(list, 'POST', prompt('cancel'))));
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 429]);
  const winner = competing.findIndex(r => r.ok);
  const actor = [dev, alice][winner];
  const { id } = await competing[winner].json();
  assert.equal((await competing[1 - winner].json()).code, 'turn_limit');
  assert.equal(lab.supervisor.size, 1);
  assert.equal((await south.api('/admin/health')).workers, 0);
  const { id: temp } = await dev.api('/temporary', 'POST', {});
  await dev.api(`/temporary/${temp}/messages`, 'POST', prompt('held'), 429);
  await dev.api('/projects', 'POST', { name: 'No registration' }, 429);
  assert.equal(lab.supervisor.size, 1);
  assert.deepEqual(await admin.api('/admin/health'), { ready: true, workers: 2, turns: 1, queued: 0, tokens: null });
  await actor.api(`${list}/${id}/cancel`, 'POST', {});
  await terminal(actor, id, 'aborted');
  await dev.api(`/temporary/${temp}`, 'DELETE', {});
  assert.deepEqual(await admin.api('/admin/health'), { ready: true, workers: 0, turns: 0, queued: 0, tokens: null });
  const { id: project } = await dev.api('/projects', 'POST', { name: 'Upload limits' });
  const files = `/projects/${project}/files`;
  for (let n = 0; n < 4; n++) await dev.api(files, 'POST', { name: `${n}.txt`, text: 'x'.repeat(8192) });
  await dev.api(files, 'POST', { name: 'extra.txt', text: 'x' }, 413);
  assert.equal((await dev.api(files)).items.length, 4);
});

test('rate budget does not strand active work and refreshes only at the window boundary', async t => {
  let now = Date.now();
  // /me, first send and the live stream exhaust the window. Cancellation
  // must remain available before the budget resets, not just afterwards.
  const lab = await managedLab(t, { now: () => now, requestLimit: 3 });
  const actor = await signIn(lab);
  const { id } = await actor.api(list, 'POST', prompt('cancel'));
  const feed = stream(await actor.raw(`${list}/${id}/events`));
  await until(feed, s => s.draft === 'reply:');
  await actor.api(list, 'GET', undefined, 429);
  await actor.api(`${list}/${id}/cancel`, 'POST', {});
  await until(feed, s => s.status === 'aborted');
  assert.ok((await feed.next()).done);
  now += 59_999;
  await actor.api(list, 'GET', undefined, 429);
  now++;
  await terminal(actor, id, 'aborted');
});

test('scoped audit redaction, append-only retention, fail-closed storage and policy outages', async t => {
  const lab = await managedLab(t);
  const auditor = await signIn(lab, 'auditor'), admin = await signIn(lab, 'admin'), actor = await signIn(lab);
  const marker = randomUUID();
  const response = await actor.raw(list, 'POST', prompt(marker));
  const { id } = await response.json();
  await terminal(actor, id);
  await admin.api(`${list}/${id}/history`, 'GET', undefined, 403);
  await actor.api('/admin/audit', 'GET', undefined, 403);
  const { items } = await auditor.api('/admin/audit');
  assert.ok(items.every(row => row.tenant === 'north'));
  assert.ok(items.some(row => row.action === 'turn' && row.outcome === 'completed' && row.resource === id && row.actor &&
    row.request === response.headers.get('x-request-id')));
  assert.ok(items.some(row => row.action === 'history' && row.outcome === 'denied'));
  const visible = JSON.stringify([items, await admin.api('/admin/policy')]);
  for (const secret of [marker, actor.cookie, actor.me.csrf]) assert.ok(!visible.includes(secret));
  assert.ok(!(await (await signIn(lab, 'southadmin')).api('/admin/audit')).items.some(row => row.resource === id));
  assert.throws(() => lab.db.exec('UPDATE audit SET outcome=\'changed\''), /immutable/);
  assert.throws(() => lab.db.exec('DELETE FROM audit'), /retained/);
  lab.db.exec(`WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM seq WHERE n<513)
    INSERT INTO audit SELECT n, 'retention', 'north', NULL, NULL, 'sample', 'ok' FROM seq`);
  assert.equal(lab.db.prepare("SELECT count(*) n FROM audit WHERE tenant='north'").get().n, 512);
  assert.ok(lab.db.prepare("SELECT count(*) n FROM audit WHERE tenant='south'").get().n > 0);
  lab.directory.available = false;
  await actor.api('/capabilities', 'GET', undefined, 503);
  lab.directory.available = true;
  const { policy, revision } = await admin.api('/admin/policy');
  const { ticket } = await admin.api('/admin/preview', 'POST', { policy, revision });
  lab.db.exec(`CREATE TRIGGER fail_policy BEFORE INSERT ON audit WHEN NEW.action='policy.apply'
    BEGIN SELECT raise(ABORT,'audit unavailable'); END;`);
  await admin.api('/admin/apply', 'POST', { revision, ticket, confirm: true }, 503);
  assert.equal((await admin.api('/admin/policy')).revision, revision);
  lab.db.exec('PRAGMA query_only=ON');
  try { await actor.api(list, 'POST', prompt('no allocation'), 503); }
  finally { lab.db.exec('PRAGMA query_only=OFF'); }
  assert.equal(lab.supervisor.size, 1);
});
