import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { zstdDecompressSync } from 'node:zlib';
import { prompt, signIn, stream, terminal, until } from '../m25/client.mjs';
import { scratch } from '../m25/lab.mjs';
import { temporaryLab } from './fixtures.mjs';
import { inspectLive } from './inspect.mjs';

const markers = () => Object.fromEntries(['input', 'output', 'tool', 'result', 'file', 'error', 'event'].map(k => [k, randomUUID()]));
function absent(data, values) {
  for (const [kind, marker] of Object.entries(values)) assert.ok(!data.includes(marker), `${kind} retained outside room`);
}
function scan(path, values, control) {
  let detected = false;
  for (const file of readdirSync(path, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    assert.ok(file.isFile());
    const bytes = readFileSync(join(file.parentPath, file.name));
    const content = file.name.endsWith('.zstd') ? zstdDecompressSync(bytes) : bytes;
    absent(content, values);
    if (control && content.includes(control)) detected = true;
  }
  if (control) assert.ok(detected, 'positive control missing');
}

async function durable(lab, values, control) {
  const { db, path, supervisor } = lab;
  const [row, ...other] = db.prepare('SELECT * FROM conversations').all();
  assert.equal(other.length, 0);
  assert.ok(row.title === control);
  assert.equal(supervisor.size, 1);
  const cold = scratch();
  supervisor.find({ tenant: row.tenant, user: row.owner }, row).snapshot(cold);
  scan(cold, values, control);
  scan(dirname(path), values, control);
  absent(JSON.stringify(db.prepare('SELECT * FROM audit').all()), values);
  const copy = scratch();
  const target = join(copy, 'restore.sqlite');
  await backup(db, target);
  const restored = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.ok(restored.prepare('SELECT title FROM conversations').get().title === control);
    assert.equal(restored.prepare('SELECT count(*) AS n FROM sends').get().n, 1);
  } finally { restored.close(); }
  scan(copy, values, control);
}

const endings = ['stop', 'expiry', 'logout', 'revoke', 'death', 'restart', 'credentials', 'failure', 'outage'];
for (const ending of endings) test(`marker sweep: ${ending}`, async t => {
  let now = Date.now();
  const lab = await temporaryLab(t, { ttlMs: ending === 'expiry' ? 7500 : 20_000, now: () => now });
  const actor = await signIn(lab, 'tess');
  const control = randomUUID();
  const { id: persistent } = await actor.api('/conversations', 'POST', prompt(control));
  await terminal(actor, persistent);
  const values = markers();
  // The output marker is generated inside the model. Re-scan the cold
  // baseline with its real value once the response is available.
  const baseline = scratch();
  await backup(lab.db, join(baseline, 'before.sqlite'));
  assert.equal(lab.rooms.size, 0);
  await durable(lab, values, control);
  const { id } = await actor.api('/temporary', 'POST', {});
  const base = `/temporary/${id}`;
  const room = lab.rooms.live(id);
  const { worker } = room;
  const policy = JSON.parse(readFileSync(join(room.scratch, 'probe/patch.json')));
  for (const plugin of ['mcp-manager', 'session-log-deepseek', 'session-telemetry-otel', 'otel', 'command-feedback']) {
    assert.ok(policy.some(p => p.id === plugin && p.disabled));
  }
  assert.deepEqual(policy.find(p => p.id === 'session-query-sqlite').config, { openAt: 'never', path: ':memory:' });
  const inspection = worker.audit();
  assert.equal(inspection.isolation.marker, false);
  assert.deepEqual(inspection.isolation.network, ['lo']);
  assert.equal(inspection.log, 'none');
  assert.equal(inspection.core, 0);
  const before = inspectLive(worker.name, values);
  assert.equal(before.registered, 0);
  assert.equal(before.hits.input || before.hits.output, false);
  for (const [method, endpoint, data] of [['POST', 'upload', { text: values.file }], ['GET', 'download'], ['GET', 'export']]) {
    await actor.api(`${base}/${endpoint}`, method, data, 404);
  }
  await actor.api(`${base}/messages`, 'POST', { ...prompt(values.input), tool: values.tool, result: values.result, event: values.event }, 400);
  const turn = prompt(values.input);
  await actor.api(`${base}/messages`, 'POST', turn);
  const feed = stream(await actor.raw(`${base}/events`));
  const completed = await until(feed, s => s.status === 'completed');
  assert.equal(completed.messages.length, 2);
  assert.ok(completed.messages[0].text === values.input);
  const answer = completed.messages[1].text;
  assert.ok(answer.startsWith(`reply:${values.input} · `));
  values.output = answer.slice(-36);
  scan(baseline, values, control);
  const during = inspectLive(worker.name, values);
  assert.equal(during.registered, 0);
  assert.equal(during.logs, 1);
  assert.ok(Object.values(during.hits).every(Boolean));
  assert.equal(worker.notifications.length, 0);
  assert.equal((await actor.api('/conversations')).items.length, 1);
  assert.equal((await actor.api(`/conversations?q=${values.input}`)).items.length, 0);
  await actor.api(`/conversations/${id}/history`, 'GET', undefined, 404);
  await durable(lab, values, control);
  scan(room.scratch, values);
  if (ending === 'restart') await feed.return();
  if (ending === 'stop' || ending === 'failure') {
    const text = ending === 'failure' ? `fixture:failure:${values.error}` : 'cancel';
    await actor.api(`${base}/messages`, 'POST', prompt(text));
    await until(feed, s => s.draft === 'reply:');
  }
  switch (ending) {
    case 'stop': await actor.api(base, 'DELETE', {}); break;
    case 'logout': await actor.api('/logout', 'POST', {}); break;
    case 'revoke': lab.directory.change(lab.provider.issuer, 'tess', { denied: ['temporary'] }); break;
    case 'death': await worker.kill(); break;
    case 'restart': await lab.restart(); break;
    case 'credentials': now += 901_000; break;
    case 'outage': lab.directory.available = false; break;
  }
  if (ending !== 'restart') {
    const end = await until(feed, s => s.status === 'ended');
    assert.deepEqual(Object.keys(end).sort(), ['eventId', 'status']);
    assert.equal((await feed.next()).done, true);
  }
  await worker.closed;
  await room.ending;
  assert.equal(lab.rooms.size, 0);
  assert.equal(room.view, null);
  assert.equal(existsSync(room.scratch), false);
  assert.deepEqual(worker.audit(), { live: false, children: 0 });
  absent(JSON.stringify(worker.observations), values);
  const records = lab.db.prepare("SELECT outcome FROM audit WHERE action='temporary.end' AND resource=?").all(id);
  const outcome = { stop: 'stopped', expiry: 'expired', logout: 'logout', death: 'lost', restart: 'shutdown', failure: 'failed' };
  assert.deepEqual(records.map(record => record.outcome), [outcome[ending] ?? 'revoked']);
  const denied = { credentials: 401, logout: 401, restart: 401, revoke: 403, outage: 503 }[ending] ?? 410;
  await actor.api(`${base}/events`, 'GET', undefined, denied, { 'last-event-id': completed.eventId });
  await actor.api(`${base}/messages`, 'POST', turn, denied);
  lab.directory.available = true;
  const fresh = await signIn(lab, 'tess');
  await fresh.api('/temporary', 'GET', undefined, ending === 'revoke' ? 403 : 410);
  await fresh.api(`${base}/download`, 'GET', undefined, 404);
  await durable(lab, values, control);
  const history = await fresh.api(`/conversations/${persistent}/history`);
  assert.ok(history.messages.length === 2 && history.messages[1].text === `reply:${control}`);
  absent(JSON.stringify(history), values);
});
