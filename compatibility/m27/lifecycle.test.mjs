import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { clean, prompt, signIn, stream } from '../m25/client.mjs';
import { temporaryLab } from './fixtures.mjs';

test('privacy checks distinguish opaque login data from private fields without logging either', () => {
  const csrf = 'cwd' + 'a'.repeat(40);
  const marker = randomUUID();
  clean(JSON.stringify({ name: 'Solo', csrf }), '/me');
  for (const [route, body] of [['/me', { csrf, cwd: marker }], ['/me', { csrf, name: '/state/' + marker }],
    ['/temporary', { csrf, text: marker }], ['/temporary', { sessionId: marker }]]) {
    assert.throws(() => clean(JSON.stringify(body), route), error =>
      error.message === 'private data in client response' && !JSON.stringify(error).includes(marker) &&
      !JSON.stringify(error).includes(csrf));
  }
});

const temporary = '/temporary';
async function completed(actor, id, last) {
  const response = await actor.raw(`${temporary}/${id}/events`, 'GET', undefined, last ? { 'last-event-id': last } : {});
  assert.equal(response.headers.get('cache-control'), 'no-store');
  for await (const state of stream(response)) {
    if (state.status === 'completed') return state;
    assert.equal(state.status, 'running');
  }
  assert.fail('missing completion');
}

test('independent temporary grant, admission without content, isolated native Chat, bounded replay and immutable retention', async t => {
  const lab = await temporaryLab(t);
  const solo = await signIn(lab, 'solo');
  const caps = await solo.api('/capabilities');
  assert.equal(caps.personalChat, false);
  assert.equal(caps.temporaryChat, true);
  await solo.api('/conversations', 'POST', prompt('no fallback'), 403);
  for (const name of ['alice', 'admin', 'bob']) {
    const denied = await signIn(lab, name);
    assert.equal((await denied.api('/capabilities')).temporaryChat, false);
    await denied.api(temporary, 'POST', {}, 403);
  }
  await solo.api(temporary, 'POST', prompt('never accepted'), 400);
  await solo.api(temporary, 'POST', {}, 403, { 'x-csrf': 'invalid' });
  assert.equal(lab.rooms.size, 0);
  const create = () => solo.api(temporary, 'POST', {});
  const [room, duplicate] = await Promise.all([create(), create()]);
  assert.deepEqual(room, duplicate);
  const { id } = room;
  const base = `${temporary}/${id}`;
  const live = lab.rooms.live(id);
  const worker = live.worker;
  const policy = worker.audit();
  assert.deepEqual(policy.isolation.network, ['lo']);
  assert.deepEqual(policy.mounts.filter(m => m.writable), []);
  assert.deepEqual(policy.tmpfs.sort(), ['/state', '/tmp']);
  assert.equal(policy.log, 'none');
  assert.equal(policy.core, 0);
  for (const actor of [await signIn(lab, 'solo'), await signIn(lab, 'tess'), await signIn(lab, 'other')]) {
    await actor.api(base + '/events', 'GET', undefined, 410);
    await actor.api(base + '/messages', 'POST', prompt('other'), 410);
    await actor.api(base, 'DELETE', {}, 410);
  }
  await solo.api(base + '/messages', 'POST', { ...prompt('discard'), mode: 'standard' }, 403);
  for (const extra of [{ project: randomUUID() }, { tool: 'shell' }, { attachment: 'file' }, { retention: 'persistent' }]) {
    await solo.api(base + '/messages', 'POST', { ...prompt('discard'), ...extra }, 400);
  }
  for (const method of ['page', 'resume', 'register', 'answer', 'mcp', 'skill', 'subagent', 'upload', 'download']) {
    await assert.rejects(worker.call(method), /refused/);
  }
  const one = prompt('turn one');
  await solo.api(base + '/messages', 'POST', one);
  await solo.api(base + '/messages', 'POST', one);
  await solo.api(base + '/messages', 'POST', { ...one, text: 'changed' }, 409);
  const first = await completed(solo, id);
  assert.equal(first.messages.length, 2);
  assert.deepEqual(await completed(solo, id, first.eventId), first);
  for (const last of [`${randomUUID()}:0`, `${id}:999999`, `${id}:1:2`]) {
    await solo.api(base + '/events', 'GET', undefined, 409, { 'last-event-id': last });
  }
  await solo.api(base + '/messages', 'POST', prompt('turn two'));
  const second = await completed(solo, id);
  assert.notEqual(first.attempt, second.attempt);
  assert.equal(second.messages.length, 4);
  const requests = worker.observations.filter(o => o.kind === 'request');
  assert.deepEqual(requests.map(o => o.users), [1, 2]);
  for (const request of requests) {
    assert.equal(request.preset, 'chat');
    assert.deepEqual(request.tools, []);
    assert.equal(request.registered, false);
  }
  await solo.api(base, 'DELETE', {});
  assert.equal(live.view, null);
  assert.equal(live.receipts.size, 0);
  assert.equal(lab.supervisor.size, 0);
  assert.deepEqual(worker.audit(), { live: false, children: 0 });
});

test('missing storage and policy, runtime loss of storage, admission rollback without cancelling expiry', async t => {
  const lab = await temporaryLab(t, { storage: null, ttlMs: 6500 });
  const actor = await signIn(lab, 'tess');
  assert.equal((await actor.api('/capabilities')).temporaryChat, false);
  await actor.api(temporary, 'POST', {}, 503);
  lab.rooms.policy.storage = 'tmpfs';
  lab.directory.available = false;
  await actor.api(temporary, 'POST', {}, 503);
  lab.directory.available = true;
  assert.equal(lab.rooms.size + lab.supervisor.size, 0);
  const first = await actor.api(temporary, 'POST', {});
  const live = lab.rooms.live(first.id);
  lab.rooms.policy.storage = null;
  const rejected = await actor.raw(`${temporary}/${first.id}/messages`, 'POST', prompt('never dispatched'));
  // The sweep may already have revoked the room before the request arrived.
  assert.ok([410, 503].includes(rejected.status));
  await rejected.body.cancel();
  await live.ending;
  assert.equal(live.worker.observations.some(o => o.kind === 'request'), false);
  lab.rooms.policy.storage = 'tmpfs';
  const { id } = await actor.api(temporary, 'POST', {});
  const room = lab.rooms.live(id);
  lab.rooms.policy.enabled = false;
  await actor.api(temporary, 'POST', {}, 503);
  assert.equal((await actor.api('/capabilities')).temporaryChat, false);
  const feed = stream(await actor.raw(`${temporary}/${id}/events`));
  assert.equal((await feed.next()).value.status, 'ready');
  assert.equal((await feed.next()).value.status, 'ended');
  await room.ending;
  assert.equal(room.worker.audit().live, false);
  assert.equal(lab.rooms.size, 0);
});

test('real cleanup failure retries without restoring access; late requests cannot reach a replacement', async t => {
  const lab = await temporaryLab(t);
  const actor = await signIn(lab, 'tess');
  const { id } = await actor.api(temporary, 'POST', {});
  const room = lab.rooms.live(id);
  const pending = prompt('cancel');
  await actor.api(`${temporary}/${id}/messages`, 'POST', pending);
  const directory = join(room.scratch, 'probe');
  chmodSync(directory, 0o500);
  try {
    const stop = actor.api(`${temporary}/${id}`, 'DELETE', {});
    await room.worker.closed;
    await actor.api(`${temporary}/${id}/events`, 'GET', undefined, 410);
    chmodSync(directory, 0o700);
    await stop;
  } finally { if (existsSync(directory)) chmodSync(directory, 0o700); }
  assert.equal(existsSync(room.scratch), false);
  assert.equal(lab.db.prepare("SELECT outcome FROM audit WHERE action='temporary.end' AND resource=?").get(id).outcome, 'cleanup_retry');
  const next = await actor.api(temporary, 'POST', {});
  assert.notEqual(next.id, id);
  await actor.api(`${temporary}/${id}/messages`, 'POST', pending, 410);
  await actor.api(`${temporary}/${id}`, 'DELETE', {}, 410);
  assert.equal(lab.rooms.live(next.id).worker.observations.some(o => o.kind === 'request'), false);
  await actor.api(`${temporary}/${next.id}`, 'DELETE', {});
});
