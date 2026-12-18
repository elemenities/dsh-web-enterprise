import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sinkAudit } from './product-temporary-sinks.mjs';
import { exerciseTemporaryBrowser, openPage, watch } from './product-temporary-browser.mjs';

const temporary = ['chat.temporary.create', 'model.local.use'];
const chat = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.search', 'chat.personal.update'];
const role = (group, allow) => ({ group, allow, deny: [] });
const turn = text => ({ key: randomUUID(), text });

export async function exerciseTemporary(ctx) {
  const { run, sign, me, api, origin, user, password, passwordHash, env, policy, save, path, audit, fixtureState } = ctx;
  const flag = `${path}.temporary`;
  const swaps = readFileSync('/proc/swaps', 'utf8').trim().split('\n').length - 1;
  const piped = readFileSync('/proc/sys/kernel/core_pattern', 'utf8').startsWith('|');
  console.log(`Temporary host: swap devices=${swaps}, piped core handler=${piped}; synthetic rehearsal only, enablement BLOCKED`);
  const marker = value => writeFileSync(flag, value + '\n', { mode: 0o600 });
  const store = `${path}.control`;
  mkdirSync(store, { mode: 0o700 });
  env.DSH_ENTERPRISE_CHAT = store;
  const local = subject => ({ ...user(subject, [subject]), issuer: 'local', passwordHash });
  const all = [...chat, ...temporary];
  policy.local = true;
  policy.lifetimeSeconds = 900;
  policy.tenants = [
    { id: 'north', enabled: [...all, 'role.manage'], accounts: [user('alice'),
      { ...user('admin', ['admins']), adminApproved: true }, ...['solo', 'both', 'plain', 'nomodel'].map(local)],
      roles: [role('employees', all), role('admins', ['role.manage']), role('solo', temporary), role('both', all),
        role('plain', chat), role('nomodel', ['chat.temporary.create'])] },
    { id: 'south', enabled: temporary, accounts: [user('bob')], roles: [role('employees', temporary)] },
  ];
  save();
  const login = async username => {
    const response = await api('local', '', { origin: origin(), 'x-login': 'local', 'content-type': 'application/json' },
      JSON.stringify({ username, password }));
    assert.equal(response.status, 204);
    return response.headers.getSetCookie().find(c => c.startsWith('__Host-session=')).split(';')[0];
  };
  const request = async (token, route, status = 200, body, extra = {}) => {
    const headers = body === undefined ? {} : { origin: origin(), 'content-type': 'application/json', 'x-csrf': (await me(token)).csrf };
    const r = await api(route, token, { ...headers, ...extra }, JSON.stringify(body));
    assert.equal(r.status, status, `${route.split('/').at(0)}: expected ${status}, got ${r.status}`);
    if (status === 401 || status === 204) return;
    assert.match(r.headers.get('cache-control'), /no-store/);
    const value = await r.json();
    if (status >= 400) {
      assert.deepEqual(Object.keys(value).sort(), ['code', 'request', 'version']);
      assert.equal(value.request, r.headers.get('x-request-id'));
    }
    return value;
  };
  const open = token => request(token, 'temporary', 200, {});
  const send = (token, id, input, status = 202) => request(token, `temporary/${id}/messages`, status, input);
  const stop = (token, id) => request(token, `temporary/${id}/stop`, 204, {});
  const until = async (token, id, ready) => {
    const deadline = Date.now() + 10000;
    for (;;) {
      const view = await request(token, `temporary/${id}`);
      if (ready(view)) return view;
      assert.ok(Date.now() < deadline, 'temporary reply deadline');
      await delay(80);
    }
  };
  const control = randomUUID();
  let id;
  try {
    await run(async () => {
      const token = await login('both');
      await request(token, 'temporary', 403, {});
      ({ id } = await request(token, 'conversations', 202, { ...turn(control), mode: 'chat', model: 'local' }));
      const response = await api(`conversations/${id}/events`, token, { accept: 'text/event-stream' });
      assert.equal(response.status, 200);
      assert.ok((await response.text()).includes(`reply:${control}`));
      await request(token, `conversations/${id}/rename`, 204, { title: control });
    });
    env.DSH_ENTERPRISE_TEMPORARY = flag;
    marker('open');
    await run(async () => {
      const token = await sign('alice');
      assert.ok(!(await request(token, 'capabilities')).actions.includes(temporary[0]));
      await request(token, 'temporary', 503, {}); // An operator flag alone is never sufficient.
    });
    const sample = '<img src=x> synthetic';
    await run(async () => {
      const token = await sign('alice');
      await request('', 'temporary', 401);
      for (const actor of [await login('plain'), await login('nomodel'), await sign('admin')]) {
        await request(actor, 'temporary', 403);
        await request(actor, 'temporary', 403, {});
      }
      unlinkSync(flag);
      await request(token, 'temporary', 503, {});
      marker('wrong');
      await request(token, 'temporary', 503, {});
      marker('open');
      chmodSync(flag, 0o644);
      await request(token, 'temporary', 503, {});
      chmodSync(flag, 0o600);
      await request(token, 'temporary', 403, {}, { 'x-csrf': 'wrong' });
      await request(token, 'temporary', 400, { text: sample });
      const solo = await login('solo');
      assert.deepEqual((await request(solo, 'capabilities')).actions, [temporary[0]]);
      await request(solo, 'conversations', 403);
      const openBegin = Date.now();
      const [first, duplicate] = await Promise.all([open(token), open(token)]);
      assert.ok(first.expiresAt >= openBegin + 20_000 && first.expiresAt <= Date.now() + 20_000);
      assert.deepEqual(first, duplicate);
      assert.deepEqual(Object.keys(first).sort(), ['cursor', 'draft', 'expiresAt', 'id', 'messages', 'status']);
      const room = `temporary/${first.id}`;
      assert.equal((await request(token, 'temporary')).id, first.id);
      for (const stranger of [await sign('alice'), await sign('bob'), solo]) {
        await request(stranger, 'temporary', 204);
        await request(stranger, room, 404);
        await send(stranger, first.id, {}, 404);
        await request(stranger, `${room}/stop`, 404, {});
      }
      await request(token, `${room}?cursor=1`, 409);
      await request(token, room, 409, undefined, { 'last-event-id': '1' });
      for (const route of ['events', 'history', 'export', 'download', 'files', 'memory', 'artifacts', 'tools', 'mcp',
        'delegate', 'upload', 'projects', 'agent', 'standard', 'approvals', 'skills', 'connectors']) {
        await request(token, `${room}/${route}`, 403);
        await request(token, `${room}/${route}`, 403, {});
      }
      for (const field of ['mode', 'project', 'model', 'tool', 'attachment', 'retention']) {
        await request(token, 'temporary', 400, { [field]: 'standard' });
        await send(token, first.id, { ...turn(sample), [field]: 'standard' }, 400);
      }
      for (const input of [{ key: 'bad', text: sample }, turn(' '), turn('x'.repeat(4097))]) await send(token, first.id, input, 400);
      await send(token, first.id, turn(randomUUID()), 403);
      const once = turn(sample);
      await send(token, first.id, once);
      await send(token, first.id, once);
      await send(token, first.id, { ...once, text: 'cancel' }, 409);
      const view = await until(token, first.id, v => v.status === 'completed');
      assert.equal(view.messages.length, 2);
      assert.equal(view.expiresAt, first.expiresAt);
      await send(token, first.id, turn('cancel'));
      await until(token, first.id, v => v.draft === 'reply:');
      await send(token, first.id, turn(sample), 409);
      marker('drain');
      assert.ok(!(await request(token, 'capabilities')).actions.includes(temporary[0]));
      await request(token, 'temporary', 503, {});
      await send(token, first.id, turn(sample), 503);
      await request(token, room);
      await stop(token, first.id);
      await request(token, room, 404);
      await send(token, first.id, turn(sample), 404);
      marker('open');
      console.log('Temporary API: disabled, invalid storage, independent grants, cross-login and tenant, strict input, replay, concurrent open, multi-turn and drain passed');
      await exerciseTemporaryBrowser(ctx, sample);
    }, undefined, [sample, 'cancel']);

    for (const ending of ['stop', 'logout', 'grant-loss', 'expiry', 'death', 'restart', 'native-error', 'policy-outage', 'storage-loss', 'credential-expiry']) {
      const markers = Object.fromEntries(['input', 'output', 'tool', 'result', 'event', 'file', 'error'].map(k => [k, randomUUID()]));
      let scan, token, room;
      if (ending === 'credential-expiry') { policy.lifetimeSeconds = 10; save(); }
      await run(async crash => {
        const page = await openPage(ctx, 'both');
        const cookie = (await page.context().cookies(origin())).find(c => c.name === '__Host-session');
        token = `${cookie.name}=${cookie.value}`;
        scan = await sinkAudit({ ...ctx, store }, { id, control }, markers);
        room = await open(token);
        scan.live(false);
        await send(token, room.id, turn(markers.input));
        const answer = (await until(token, room.id, v => v.status === 'completed')).messages.at(-1).text;
        const prefix = `reply:${markers.input} · `;
        assert.ok(answer.startsWith(prefix));
        markers.output = answer.slice(prefix.length);
        assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(markers.output), 'missing model UUID');
        scan.live(true);
        const clear = await watch(page, origin);
        await scan.durable();
        const found = await request(token, 'conversations/search', 200, { q: markers.input, archived: false });
        assert.deepEqual(found.items, []);
        await request(token, `conversations/${room.id}/history`, 404);
        if (ending === 'native-error') await send(token, room.id, turn(`fixture:failure:${markers.error}`));
        else {
          await send(token, room.id, turn('cancel'));
          await until(token, room.id, v => v.draft === 'reply:');
        }
        if (ending === 'stop') await stop(token, room.id);
        if (ending === 'logout') await request(token, 'logout', 204, {});
        if (ending === 'grant-loss') { policy.tenants[0].roles.find(r => r.group === 'both').allow = chat; save(); }
        if (ending === 'policy-outage') renameSync(path, `${path}.held`);
        if (ending === 'storage-loss') unlinkSync(flag);
        if (ending === 'death') scan.kill();
        if (ending === 'restart') crash();
        if (ending === 'expiry') marker('drain');
        await clear();
        if (ending === 'expiry') assert.ok(Date.now() >= room.expiresAt, 'lease ended early');
        if (ending === 'restart') return;
        await scan.gone();
        if (ending === 'policy-outage') renameSync(`${path}.held`, path);
        if (ending === 'storage-loss' || ending === 'expiry') marker('open');
        const revoked = ['grant-loss', 'logout', 'credential-expiry', 'policy-outage'].includes(ending);
        await request(token, `temporary/${room.id}`, revoked ? 401 : 404);
        await scan.durable();
      }, undefined, [markers.input, 'cancel', `fixture:failure:${markers.error}`]);
      if (ending === 'restart') {
        // Inspect the dead controller's state before startup can sweep it.
        await scan.durable();
      }
      policy.lifetimeSeconds = 900;
      policy.tenants[0].roles.find(r => r.group === 'both').allow = all;
      save();
      await run(async () => {
        await scan.gone();
        assert.ok(!existsSync(scan.staging), 'old launch code still present');
        await request(token, `temporary/${room.id}`, 401);
        const fresh = await login('both');
        await request(fresh, `temporary/${room.id}`, 404);
        const entries = (await request(fresh, 'conversations')).items;
        assert.ok(entries.length === 1 && entries[0].id === id && entries[0].title === control);
        const history = await request(fresh, `conversations/${id}/history`);
        assert.ok(history.messages.length === 2 && history.messages[1].text === `reply:${control}`);
        await scan.durable();
      });
      console.log(`Temporary ${ending}: native markers, browser clear, removal, database restore and cold persistent control passed`);
    }
    const records = readFileSync(audit, 'utf8').trim().split('\n').map(JSON.parse).filter(e => e.action.startsWith('temporary.'));
    assert.ok(records.every(e => !e.resource && Object.keys(e).every(k => ['time', 'action', 'actor', 'tenant', 'revision', 'request', 'status'].includes(k))));
    for (const action of ['open', 'send', 'stopped', 'expired', 'revoked', 'lost']) assert.ok(records.some(e => e.action === `temporary.${action}`), action);
    assert.ok(!records.some(e => e.action === 'temporary.cleanup_failed'));
    // Withdraw only the disposable controller's private copy of the CLI.
    // The existing worker still exits on EOF, but removal cannot be proven.
    const cli = env.DSH_ENTERPRISE_DOCKER;
    const copy = `${path}.docker`;
    copyFileSync(cli, copy);
    env.DSH_ENTERPRISE_DOCKER = copy;
    try {
      await run(async () => {
        const actor = await sign('alice');
        const room = await open(actor);
        chmodSync(copy, 0o600);
        await stop(actor, room.id);
        const deadline = Date.now() + 8000;
        while (!readFileSync(audit, 'utf8').includes('temporary.cleanup_failed')) {
          assert.ok(Date.now() < deadline, 'cleanup failure not recorded');
          await delay(100);
        }
        chmodSync(copy, 0o700);
        await request(actor, `temporary/${room.id}`, 404);
        await request(actor, 'temporary', 503, {});
        assert.ok(!(await request(actor, 'capabilities')).actions.includes(temporary[0]));
      }, undefined, [sample]);
    } finally { env.DSH_ENTERPRISE_DOCKER = cli; unlinkSync(copy); }
    await run(async () => {
      const actor = await sign('alice');
      const room = await open(actor);
      await stop(actor, room.id);
    }, undefined, [sample]);
    console.log('Temporary cleanup: unprovable removal quarantined, admission restored only after restart and drain');
  } finally {
    delete env.DSH_ENTERPRISE_TEMPORARY;
    env.DSH_ENTERPRISE_CHAT = ctx.store;
    for (const entry of readdirSync(store, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)) fixtureState(store, entry.name, ['/usr/bin/find', '/state', '-mindepth', '1', '-delete'], true);
    }
  }
}
