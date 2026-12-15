// Exercise the managed controller separately from the stopped legacy fork migration.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { fetchLocal, prompt, signIn, stream, terminal, until } from '../m25/client.mjs';
import { managedLab } from '../m28/fixtures.mjs';
import { capture, restore } from './checkpoint.mjs';

const list = '/conversations';
const standard = (text, project) => ({ ...prompt(text), mode: 'standard', project });
const answer = (state, value) => ({ attempt: state.attempt, kind: state.pending.kind, request: state.pending.request, value });
const pending = async (actor, id, kind) => {
  const feed = stream(await actor.raw(`${list}/${id}/events`));
  const snapshot = await until(feed, state => state.pending?.kind === kind);
  await feed.return();
  return snapshot;
};

async function change(admin, edit) {
  const { policy, revision } = await admin.api('/admin/policy');
  edit(policy);
  const { ticket } = await admin.api('/admin/preview', 'POST', { policy, revision });
  return admin.api('/admin/apply', 'POST', { revision, ticket, confirm: true });
}

// Deterministic sweep of one directory. Markers are never printed; a
// failure only names the kind of residue that was found.
function scan(dir, values) {
  let detected = false;
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    assert.ok(file.isFile());
    const bytes = readFileSync(join(file.parentPath, file.name));
    const content = file.name.endsWith('.zstd') ? zstdDecompressSync(bytes) : bytes;
    for (const [kind, marker] of Object.entries(values)) {
      if (kind === 'control') detected ||= content.includes(marker);
      else assert.ok(!content.includes(marker), `${kind} residue in snapshot`);
    }
  }
  assert.ok(detected, 'positive control missing');
}

test('restore replays a coherent snapshot: grants, history, files, streams, revocation and rollback', async t => {
  const lab = await managedLab(t, { ttlMs: 7500 });
  const control = randomUUID();
  const expired = randomUUID();
  const admin = await signIn(lab, 'admin'), southadmin = await signIn(lab, 'southadmin');
  await change(admin, policy => {
    policy.roles.push({ name: 'notetaker', allow: ['project.agent', 'tool:note', 'file.write'], deny: [] });
    policy.assignments.push({ subject: 'mate', roles: ['notetaker'] });
  });
  const dev = await signIn(lab, 'dev'), mate = await signIn(lab, 'mate');
  const scoped = await signIn(lab, 'auditor');
  await scoped.api('/admin/policy', 'GET', undefined, 403);
  const preferences = { theme: 'dark', simple: true };
  await dev.api('/preferences', 'POST', preferences);
  assert.deepEqual(await dev.api('/preferences'), preferences);
  const { id: personal } = await dev.api(list, 'POST', prompt(control));
  await terminal(dev, personal);
  const { id: project } = await dev.api('/projects', 'POST', { name: 'Shared notes' });
  const path = `/projects/${project}`;
  await dev.api(path + '/members', 'POST', { member: mate.me.member, active: true });
  const { id: file } = await dev.api(path + '/files', 'POST', { name: 'keep.txt', text: 'retained' });
  assert.equal((await mate.api(`${path}/files/${file}`)).text, 'retained');
  await scoped.api(`${path}/files/${file}`, 'GET', undefined, 403);
  const south = await signIn(lab, 'bob');
  const { id: bobChat } = await south.api(list, 'POST', prompt('isolation'));
  await terminal(south, bobChat);
  assert.deepEqual((await south.api(list)).items.map(item => item.id), [bobChat]);

  // Shared Standard note; the approved note becomes a generated artifact.
  const note = await mate.api(list, 'POST', standard('note: snapshot', project));
  const noteBase = `${list}/${note.id}`;
  await mate.api(noteBase + '/answer', 'POST', answer(await pending(mate, note.id, 'question'), 'upper'));
  await mate.api(noteBase + '/answer', 'POST', answer(await pending(mate, note.id, 'approval'), 'allow'));
  await terminal(mate, note.id);
  const [artifact] = (await dev.api(path + '/files')).items.filter(item => item.artifact);
  assert.ok(artifact);
  const artifactText = (await dev.api(`${path}/files/${artifact.id}`)).text;
  assert.equal(artifactText, 'SNAPSHOT');
  const rights = await mate.api('/projects');
  assert.ok(rights.items[0].upload && rights.items[0].modes.includes('standard'));

  // Ephemeral room with one completed turn, expired before the snapshot.
  const { id: room } = await dev.api('/temporary', 'POST', {});
  const roomBase = `/temporary/${room}`;
  const feed = stream(await dev.raw(`${roomBase}/events`));
  assert.equal((await feed.next()).value.status, 'ready');
  await dev.api(`${roomBase}/messages`, 'POST', prompt(expired));
  const completed = await until(feed, s => s.status === 'completed');
  const output = completed.messages.at(-1).text.slice(-36);
  assert.ok(output !== expired && /^[a-f0-9-]{36}$/.test(output));
  const values = { input: expired, output, control };
  assert.equal((await feed.next()).value.status, 'ended');
  assert.equal((await feed.next()).done, true);
  assert.equal(lab.rooms.size, 0);
  await dev.api(roomBase + '/events', 'GET', undefined, 410);

  // Capture: stops the controller; catalog, native stores and config freeze.
  const freeze = performance.now();
  const snapshot = await capture(lab);
  const captured = performance.now();
  scan(snapshot.dir, values);
  // The catalog audit table is redacted like every other surface.
  const catalog = new DatabaseSync(join(snapshot.dir, 'catalog.sqlite'), { readOnly: true });
  try {
    for (const row of catalog.prepare('SELECT * FROM audit').all()) {
      for (const [kind, marker] of Object.entries({ ...values, control })) assert.ok(!JSON.stringify(row).includes(marker), `${kind} residue in audit`);
    }
  } finally { catalog.close(); }
  assert.ok(readdirSync(join(snapshot.dir, 'native')).length >= 3, 'native stores missing');

  // Interrupted restore opens nothing; the retry reopens the same generation.
  const before = lab.path;
  await assert.rejects(restore(lab, snapshot, { interrupt: true }), /interrupted/);
  assert.equal(lab.stopped, true, 'interrupt must not reopen the controller');
  assert.equal(lab.path, before, 'interrupt must not activate the catalog');
  assert.ok(readFileSync(before).equals(readFileSync(join(snapshot.dir, 'catalog.sqlite'))),
    'interrupted recovery changed the stopped source');
  const started = performance.now();
  await restore(lab, snapshot);
  for (const actor of [dev, mate, admin, scoped, southadmin, south]) {
    const result = await fetchLocal(lab.origin + '/api/v1/me', { headers: { cookie: actor.cookie } });
    assert.equal(result.status, 401);
    await result.body.cancel();
  }
  assert.equal(lab.rooms.size, 0, 'ephemeral state is never restored');

  // Fresh logins only; the restored state is coherent across tenants.
  const freshDev = await signIn(lab, 'dev'), freshMate = await signIn(lab, 'mate');
  const freshAdmin = await signIn(lab, 'admin'), freshBob = await signIn(lab, 'bob');
  assert.deepEqual(await freshDev.api('/preferences'), preferences);
  assert.deepEqual(await freshMate.api('/preferences'), { theme: 'system', simple: false });
  assert.deepEqual((await freshDev.api(list)).items.map(item => item.id), [personal]);
  assert.deepEqual(await freshMate.api('/projects'), rights);
  assert.deepEqual((await freshBob.api(list)).items.map(item => item.id), [bobChat]);
  await freshBob.api(`${list}/${personal}/history`, 'GET', undefined, 404);
  await freshDev.api(roomBase + '/events', 'GET', undefined, 410);
  assert.equal((await freshAdmin.api('/admin/health')).ready, true);
  const ready = performance.now();
  t.diagnostic(`M29 capture ${(captured - freeze).toFixed(1)}ms; restore to authenticated readiness ${(ready - started).toFixed(1)}ms`);
  assert.equal((await freshMate.api(`${path}/files/${file}`)).text, 'retained');
  assert.equal((await freshMate.api(path + '/files')).items.length, 2);

  // Real SSE after restore: history replays and a new turn completes.
  const replay = await freshDev.api(`${list}/${personal}/history`);
  assert.ok(replay.messages.length === 2 && replay.messages[0].text === control && replay.messages[1].text === `reply:${control}`);
  const after = prompt('post-restore');
  const { id: second } = await freshDev.api(list, 'POST', after);
  assert.equal((await terminal(freshDev, second)).messages.at(-1).text, `reply:${after.text}`);
  const noteHistory = await freshMate.api(`${noteBase}/history`);
  assert.equal(noteHistory.messages.at(-1).text, 'reply:SNAPSHOT');
  assert.equal((await freshMate.api(`${path}/files/${artifact.id}`)).text, artifactText);
  const tail = await terminal(freshMate, note.id);
  assert.deepEqual((await terminal(freshMate, note.id, 'completed', tail.eventId)).messages, tail.messages);

  // Revocation after the snapshot: membership first, then the scoped role.
  await freshDev.api(path + '/members', 'POST', { member: freshMate.me.member, active: false });
  await freshMate.api(`${path}/files/${file}`, 'GET', undefined, 404);
  await freshMate.api(noteBase + '/history', 'GET', undefined, 404);
  await freshDev.api(path + '/members', 'POST', { member: freshMate.me.member, active: true });
  await change(freshAdmin, policy => { policy.assignments = policy.assignments.filter(item => item.subject !== 'mate'); });
  await freshMate.api('/projects', 'GET', undefined, 403);
  const revoked = await signIn(lab, 'mate');
  assert.equal((await revoked.api('/projects')).items[0].upload, false);
  await revoked.api(noteBase + '/history', 'GET', undefined, 403);

  // Deliberately discard post-checkpoint writes in this synthetic copy only.
  await lab.stop();
  const rollback = performance.now();
  await restore(lab, snapshot);
  const rolled = await signIn(lab, 'dev');
  const member = await signIn(lab, 'mate');
  assert.deepEqual(await member.api('/projects'), rights);
  assert.deepEqual(await rolled.api('/preferences'), preferences);
  assert.deepEqual((await rolled.api(list)).items.map(item => item.id), [personal]);
  await rolled.api(`${list}/${second}/history`, 'GET', undefined, 404);
  await rolled.api(roomBase + '/events', 'GET', undefined, 410);
  assert.equal((await member.api(`${path}/files/${file}`)).text, 'retained');
  assert.equal((await terminal(member, note.id)).messages.at(-1).text, 'reply:SNAPSHOT');
  assert.ok((await rolled.api(`${list}/${personal}/history`)).messages[0].text === control);
  assert.equal((await (await signIn(lab, 'bob')).api(list)).items.length, 1);
  t.diagnostic(`M29 rollback through smoke ${(performance.now() - rollback).toFixed(1)}ms; discarded window ${(rollback - captured).toFixed(1)}ms`);
  scan(snapshot.dir, values);
  const recovered = await capture(lab);
  assert.notEqual(recovered.dir, snapshot.dir);
  scan(recovered.dir, values);
});

test('checkpoint rejects a tampered digest before activation and reopens after repair', async t => {
  const lab = await managedLab(t);
  const actor = await signIn(lab, 'dev');
  const { id } = await actor.api(list, 'POST', prompt('checkpoint'));
  await terminal(actor, id);
  const snapshot = await capture(lab);
  // Tamper the trusted snapshot directory: the recorded digest no longer
  // matches, so restore must fail before any catalog is activated.
  const tampered = join(snapshot.dir, 'tamper.txt');
  writeFileSync(tampered, randomUUID());
  await assert.rejects(restore(lab, snapshot), /digest/);
  assert.equal(lab.stopped, true, 'tampered restore must not reopen the controller');
  // Remove the foreign entry; the original digest matches again.
  rmSync(tampered);
  await restore(lab, snapshot);
  const reopened = await signIn(lab, 'dev');
  assert.deepEqual((await reopened.api(list)).items.map(item => item.id), [id]);
});