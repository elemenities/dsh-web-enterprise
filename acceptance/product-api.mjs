// M33.C installed API smoke. Runs only against the installed enterprise
// profile through the M32 identity session: never an imported controller, lab
// server, fixture issuer or legacy module. One live controller at a time, so
// the second run() call is a real restart of the same private store. Synthetic
// markers only; no transcript, credential or internal identifier is logged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
// Nothing a browser may see: host paths, native identifiers, grants or raw
// runtime fields.
const LEAK = /(?:\/state\/|\/home\/|\/tmp\/|\/opt\/|\/var\/|\/Users\/|sessionId|native|cwd|preset|agentPreset|sqlite|reasoning|workspace|__Host-|scrypt|Bearer)/i;
const uuid = () => randomUUID();
const prompt = text => ({ key: uuid(), text, mode: 'chat', model: 'local' });
// The synthetic model answers each held turn with exactly this text.
const reply = text => 'reply:' + text;
// A revoked stream ends with this frame instead of closing silently.
const DENIED = { status: 'denied' };

export async function exerciseApi({ run, sign, me, api, save, policy, env, origin, audit, localSession, registry }) {
  // Only /me carries a random CSRF value; its alphabet can spell a token.
  const clean = (text, route = '') =>
    assert.ok(!LEAK.test(route === 'me' ? text.replace(/"csrf":"[\w-]{43}"/, '"csrf":null') : text),
      'private data in response');

  // A cancel is a bare 204: it carries no body and no envelope.
  async function respond(response, status, route) {
    assert.match(response.headers.get('cache-control') ?? '', /no-store/, route);
    if (status >= 400) assert.equal(response.headers.has('set-cookie'), false, route);
    assert.equal(response.status, status, `${route}: ${response.status} expected ${status}`);
    if (status === 204) return assert.equal(await response.text(), '', 'cancel returned a body');
    const text = await response.text();
    clean(text, route);
    if (status >= 400 && !response.headers.has('x-request-id')) {
      assert.ok(status === 401 || route === 'cross-origin', 'unexpected pre-dispatch rejection');
      return;
    }
    const value = JSON.parse(text);
    if (status >= 400) {
      assert.equal(value.version, 1, route);
      assert.deepEqual(Object.keys(value).sort(), ['code', 'request', 'version'], route);
      assert.equal(value.request, response.headers.get('x-request-id'), 'correlated error');
    }
    return value;
  }
  // `route` names the check in every failure message; it is never logged raw.
  const get = async (route, cookie, status = 200, headers = {}) =>
    respond(await api(route, cookie, headers), status, route);
  // Only a live Peer submits: exact origin, CSRF and a checked JSON body.
  const post = async (route, cookie, csrf, body, status = 202) =>
    respond(await api(route, cookie, { origin: origin(), 'x-csrf': csrf,
      'content-type': 'application/json' }, JSON.stringify(body ?? {})), status, route);
  const send = async (cookie, target, input, status = 202) =>
    (await post(target ? `conversations/${target.id}/messages` : 'conversations',
      cookie, await csrfOf(cookie), input, status)).id;
  const cancel = (cookie, target, csrf, attempt, status = 204) =>
    post(`conversations/${target.id}/cancel`, cookie, csrf, { attempt }, status);
  const history = (cookie, target, status = 200) => get(`conversations/${target.id}/history`, cookie, status);
  const events = (cookie, target, last) => api(`conversations/${target.id}/events`, cookie,
    { accept: 'text/event-stream', ...(last ? { 'last-event-id': last } : {}) });
  const listed = async cookie => (await get('conversations', cookie)).items.map(item => item.id);
  const csrfOf = async cookie => (await me(cookie)).csrf;
  // A denied reader still receives a typed envelope, not an event stream.
  const refusedStream = async (cookie, target, status) => respond(await events(cookie, target), status, 'events');

  // fetch's deadline covers the body too. Never swallow a parse or leak failure.
  async function* reader(response) {
    assert.equal(response.status, 200, 'event stream status');
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const lines = buffer.slice(0, end).split('\n');
        buffer = buffer.slice(end + 2);
        const data = lines.find(line => line.startsWith('data: '));
        assert.ok(data, 'sse frame without data');
        clean(data);
        yield { id: lines.find(line => line.startsWith('id: '))?.slice(4), value: JSON.parse(data.slice(6)) };
      }
    }
    assert.equal(buffer, '', 'truncated sse frame');
  }
  const until = async (feed, predicate, note) => {
    for (;;) {
      const { done, value } = await feed.next();
      assert.equal(done, false, `stream ended before ${note}`);
      if (predicate(value.value)) return value;
      assert.equal(value.value.status, 'running', `premature terminal before ${note}`);
    }
  };
  const ended = async (feed, status) => {
    const last = await until(feed, frame => frame.status !== 'running', status);
    assert.equal(last.value.status, status);
    assert.equal((await feed.next()).done, true, 'terminal left the stream open');
    return last;
  };
  // Hold a turn open until the model has produced live text for it. The
  // synthetic model emits `reply:` then pauses, so this is a real hold.
  const hold = async (cookie, target, text) => {
    const id = await send(cookie, target, prompt(text));
    const feed = reader(await events(cookie, { id }));
    await until(feed, frame => frame.draft === reply(''), 'live draft');
    return { id, feed };
  };

  let carried;
  await run(async () => {
    const aliceCookie = await sign('alice');
    const alice = { cookie: aliceCookie, user: (await me(aliceCookie)).user, csrf: await csrfOf(aliceCookie) };
    const bobCookie = await sign('bob');
    const bob = { cookie: bobCookie, user: (await me(bobCookie)).user };
    const adminCookie = await sign('admin');
    const admin = { cookie: adminCookie, user: (await me(adminCookie)).user };
    assert.deepEqual((await get('capabilities', aliceCookie)).actions, ['chat.personal.create', 'chat.personal.read', 'chat.personal.send']);
    assert.deepEqual((await get('capabilities', adminCookie)).actions, []);
    assert.equal(new Set([alice.user, bob.user, admin.user]).size, 3, 'distinct opaque principals');

    // --- Anonymous, denied and unavailable entry points -------------------
    await get('conversations', '', 401);
    await get(`conversations/${uuid()}/history`, '', 401);
    await refusedStream('', { id: uuid() }, 401);
    await post('conversations', '', uuid(), prompt('anonymous'), 401);
    // Unavailable features refuse at every entry point rather than stub.
    for (const route of ['projects', 'temporary', 'admin/policy', 'agent', 'tools', 'workspace', 'approvals']) {
      await get(route, alice.cookie, 403);
    }
    // Even a valid enterprise session must not open a parallel native carrier.
    for (const route of ['/api', '/api/auth/session', '/api/session.export', '/api/remote.mux', '/plugins/client.js',
      '/api/session/uploadBinary']) {
      const response = await fetch(origin() + route, { headers: { cookie: alice.cookie }, redirect: 'manual',
        method: route.endsWith('uploadBinary') ? 'POST' : 'GET', signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 403, route);
      assert.equal(await response.text(), 'forbidden');
    }
    // A bare collection ID is not a route; an unknown conversation is not found.
    await get('conversations/' + uuid(), alice.cookie, 403);
    await get(`conversations/${uuid()}/history`, alice.cookie, 404);
    assert.deepEqual(await get('conversations', alice.cookie), { items: [], next: null });

    // --- Rejected writes reach no side effect -----------------------------
    const refused = [
      ['cross-origin', { origin: 'https://example.invalid' }, prompt('cross origin'), 403],
      ['no origin', { origin: '', 'x-csrf': alice.csrf }, prompt('no origin'), 403],
      ['no csrf', {}, prompt('no csrf'), 403],
      ['project', { 'x-csrf': alice.csrf }, { ...prompt('extra'), project: uuid() }, 400],
      ['temporary', { 'x-csrf': alice.csrf }, { ...prompt('extra'), temporary: true }, 400],
      ['tool', { 'x-csrf': alice.csrf }, { ...prompt('extra'), tool: 'shell' }, 400],
      ['oversized', { 'x-csrf': alice.csrf }, prompt('x'.repeat(25000)), 413],
      ['wrong csrf', { 'x-csrf': uuid() }, prompt('wrong csrf'), 403],
      ['empty csrf', { 'x-csrf': '' }, prompt('empty csrf'), 403],
      ['not json', { 'x-csrf': alice.csrf, 'content-type': 'text/plain' }, prompt('not json'), 400],
      ['extra field', { 'x-csrf': alice.csrf }, { ...prompt('extra'), mode: 'standard' }, 400],
      ['bad key', { 'x-csrf': alice.csrf }, { ...prompt('bad key'), key: 'nope' }, 400],
      ['other model', { 'x-csrf': alice.csrf }, { ...prompt('other model'), model: 'cloud' }, 400],
      ['empty text', { 'x-csrf': alice.csrf }, prompt(''), 400],
    ];
    for (const [name, headers, body, status] of refused) {
      const fields = { origin: origin(), 'content-type': 'application/json', ...headers };
      if (!fields.origin) delete fields.origin;
      await respond(await api('conversations', alice.cookie, fields, JSON.stringify(body)), status, name);
    }
    // An unknown query parameter is not an API route.
    await get('conversations?after=' + uuid() + '&x=1', alice.cookie, 403);
    assert.deepEqual(await listed(alice.cookie), [], 'a rejected write created nothing');
    console.log('Anonymous, cross-origin, CSRF, body and query refusals passed without side effect');

    // --- First send: one receipt despite a concurrent retry ---------------
    const first = prompt('first private prompt');
    const second = prompt('another domain');
    // Subscribe as each worker opens; don't make a live draft depend on
    // how quickly the other tenant's container starts.
    const aliceTurn = async () => {
      const id = await send(alice.cookie, null, first);
      const feed = reader(await events(alice.cookie, { id }));
      const draft = await until(feed, frame => frame.draft === reply(''), 'live draft');
      assert.ok(draft.id);
      const joined = reader(await events(alice.cookie, { id }, draft.id));
      const [done, replay] = await Promise.all([ended(feed, 'completed'), ended(joined, 'completed')]);
      return { id, draft, done, replay };
    };
    const bobTurn = async () => {
      const id = await send(bob.cookie, null, second);
      return ended(reader(await events(bob.cookie, { id })), 'completed');
    };
    const [{ id, draft, done, replay }, twin, theirs] = await Promise.all([
      aliceTurn(), send(alice.cookie, null, first), bobTurn(),
    ]);
    assert.equal(twin, id, 'concurrent retry reused the receipt');
    const target = { id };
    const other = { id: theirs.value.id };
    assert.notEqual(other.id, id);
    assert.equal(done.value.draft, '');
    assert.deepEqual(done.value.messages.map(m => m.text), [first.text, reply(first.text)]);
    assert.equal(new Set(done.value.messages.map(m => m.id)).size, 2);
    assert.ok(done.value.cursor > draft.value.cursor);
    assert.equal(replay.id, done.id);
    assert.deepEqual(replay.value.messages, done.value.messages);
    assert.deepEqual(theirs.value.messages.map(m => m.text), [second.text, reply(second.text)]);
    assert.notEqual(done.value.attempt, theirs.value.attempt);
    carried = { target, alice, first, turns: done.value.messages.map(m => m.text) };
    await post('conversations', alice.cookie, alice.csrf, { ...first, text: 'changed' }, 409);
    await post(`conversations/${id}/messages`, alice.cookie, alice.csrf, { ...first, mode: 'standard' }, 400);
    assert.equal(await send(alice.cookie, null, first), id);
    assert.deepEqual(await listed(alice.cookie), [id]);
    console.log('Idempotent first send, mode lock and settled-receipt replay passed');

    // --- Foreign tenant and administrator ----------------------------------
    const local = await localSession();
    assert.deepEqual(await listed(local), [], 'same name in this tenant does not link accounts');
    for (const [who, cookie, status] of [['bob', bob.cookie, 404], ['local', local, 404], ['admin', admin.cookie, 403]]) {
      await get(`conversations?after=${id}`, cookie, status);
      const foreign = await csrfOf(cookie);
      const routes = [
        [`conversations/${target.id}/history`, {}, undefined],
        [`conversations/${target.id}/messages`, { origin: origin(), 'x-csrf': foreign,
          'content-type': 'application/json' }, prompt('forbidden')],
        [`conversations/${target.id}/cancel`, { origin: origin(), 'x-csrf': foreign,
          'content-type': 'application/json' }, { attempt: uuid() }],
      ];
      for (const [route, headers, body] of routes) {
        await respond(await api(route, cookie, headers, body === undefined ? undefined : JSON.stringify(body)),
          status, `${who} ${route}`);
      }
      await refusedStream(cookie, target, status);
    }
    assert.deepEqual(await listed(bob.cookie), [other.id], 'each tenant lists only its own');
    await get('conversations', admin.cookie, 403);
    console.log('Concurrent tenants isolated; foreign reads 404 and administrator reads 403');

    // No query-string credential, and no cursor the server cannot scope.
    await get(`conversations/${target.id}/events?token=${uuid()}`, alice.cookie, 403);
    await get(`conversations/${target.id}/events`, alice.cookie, 409, { 'last-event-id': `${target.id}:1:0:running` });
    await get(`conversations/${target.id}/events`, alice.cookie, 409, { 'last-event-id': 'nope' });
    console.log('Live draft, completion, scoped reconnect and stale-cursor refusal passed');

    // --- Held text is cancelled --------------------------------------------
    const live = await hold(alice.cookie, null, 'cancel');
    const attempt = (await history(alice.cookie, live)).attempt;
    const extra = await Promise.all(Array.from({ length: 3 }, () => events(alice.cookie, live)));
    for (const stream of extra) assert.equal(stream.status, 200);
    await refusedStream(alice.cookie, live, 429);
    for (const stream of extra) await stream.body.cancel();
    await cancel(alice.cookie, live, alice.csrf, attempt);
    const aborted = await ended(live.feed, 'aborted');
    carried.aborted = live.id;
    assert.equal(aborted.value.draft, '', 'held text is discarded, not persisted');
    assert.deepEqual(aborted.value.messages.map(m => [m.role, m.text]), [['user', 'cancel']]);
    await cancel(alice.cookie, live, alice.csrf, attempt, 409);
    await cancel(alice.cookie, live, alice.csrf, uuid(), 409);
    console.log('Cancellation ends a held turn as aborted without inventing an answer');

    // --- A failed turn is distinct and not implicitly resubmitted ----------
    const failure = prompt('fixture:failure');
    const failed = { id: await send(alice.cookie, null, failure) };
    const lost = await ended(reader(await events(alice.cookie, failed)), 'failed');
    assert.equal(lost.value.draft, '');
    assert.equal(await send(alice.cookie, null, failure), failed.id);
    await post(`conversations/${failed.id}/messages`, alice.cookie, alice.csrf, prompt('uncertain'), 409);
    console.log('Failed turns are distinct and uncertain writes cannot be repeated');

    const revoked = await hold(alice.cookie, null, 'cancel');
    carried.revoked = revoked.id;
    carried.failed = failed.id;
    const account = policy.tenants[0].accounts[0];
    account.groups = [];
    save();
    const denied = await revoked.feed.next();
    assert.deepEqual(denied.value.value, DENIED, 'revocation ends the stream explicitly');
    assert.equal((await revoked.feed.next()).done, true);
    await get(`conversations/${target.id}/history`, alice.cookie, 401);
    await get('conversations', alice.cookie, 401);
    await post(`conversations/${target.id}/messages`, alice.cookie, alice.csrf, prompt('after revocation'), 401);
    await cancel(alice.cookie, target, alice.csrf, uuid(), 401);
    account.groups = ['employees'];
    save();
    console.log('Policy revocation denies a held stream and every later action');

    // --- Restart, reauthenticate and resume --------------------------------
    await get('me', alice.cookie, 401);
  });

  await run(async () => {
    const cookie = await sign('alice');
    const csrf = await csrfOf(cookie);
    assert.equal((await me(cookie)).user, carried.alice.user, 'the same principal returned');
    assert.notEqual(cookie, carried.alice.cookie, 'a new session was issued after restart');
    const { items } = await get('conversations', cookie);
    assert.equal(items.length, 4);
    assert.equal(items.find(item => item.id === carried.revoked)?.status, 'failed', 'revoked worker settled on shutdown');
    await post(`conversations/${carried.revoked}/messages`, cookie, csrf, prompt('uncertain'), 409);
    const failure = await history(cookie, { id: carried.failed });
    assert.equal(failure.status, 'failed');
    assert.deepEqual(failure.messages.map(m => [m.role, m.text]), [['user', 'fixture:failure']]);
    assert.deepEqual((await get(`conversations?after=${items[0].id}`, cookie)).items, items.slice(1));
    assert.equal((await history(cookie, { id: carried.aborted })).status, 'aborted', 'cancellation survives restart');
    registry(carried.target.id, false);
    try {
      assert.equal((await history(cookie, carried.target, 503)).code, 'runtime_unavailable');
    } finally { registry(carried.target.id, true); }
    const cold = await history(cookie, carried.target);
    assert.equal(cold.status, 'completed');
    assert.deepEqual(cold.messages.map(m => m.text), carried.turns, 'the same history was restored');
    // A lost acknowledgement is recovered without a second native write.
    assert.equal(await send(cookie, null, carried.first), carried.target.id);
    const again = prompt('continue here');
    assert.equal(await send(cookie, carried.target, again), carried.target.id);
    const feed = reader(await events(cookie, carried.target));
    const next = await ended(feed, 'completed');
    assert.deepEqual(next.value.messages.map(m => m.text),
      [...carried.turns, again.text, reply(again.text)], 'the second turn continues the same transcript');
    assert.equal(new Set(next.value.messages.map(m => m.id)).size, carried.turns.length + 2);
    assert.ok(next.value.cursor > cold.cursor, 'the cursor is durable across restarts');
    const bobCookie = await sign('bob');
    await get(`conversations/${carried.target.id}/history`, bobCookie, 404);
    const adminCookie = await sign('admin');
    await get(`conversations/${carried.target.id}/history`, adminCookie, 403);
    await post('logout', cookie, csrf, {}, 204);
    console.log('Restart reauthentication resumed the same history and accepted a second turn');
  });

  // --- Audit stays redacted -------------------------------------------------
  const rows = readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const log = rows.map(row => JSON.stringify(row)).join('\n');
  for (const value of [carried.first.text, 'another domain', 'fixture:failure', env.DSH_ENTERPRISE_OIDC_SECRET]) {
    assert.ok(value && !log.includes(value), 'conversation content reached the audit log');
  }
  // The controller records one line per admission and per conversation effect.
  for (const action of ['chat.reserve', 'chat.dispatch', 'chat.completed', 'chat.aborted', 'chat.failed',
    'chat.cancel', 'chat.events', 'chat.history', 'chat.list', 'chat.send', 'chat.stop']) {
    assert.ok(rows.some(row => row.action === action), 'missing audit outcome: ' + action);
  }
  assert.ok(rows.every(row => typeof row.status === 'number' && typeof row.action === 'string'), 'audit row shape');
  // Beyond the redaction above, only actions, actors, tenants, revisions,
  // statuses and opaque resources: never a path, native id or runtime field.
  const fields = ['time', 'action', 'status', 'actor', 'tenant', 'revision', 'request', 'resource'];
  assert.ok(rows.every(row => Object.keys(row).every(key => fields.includes(key))), 'unexpected audit field');
  assert.ok(rows.filter(row => row.action.startsWith('chat.')).every(row => row.request && row.actor && row.tenant));
  console.log('Redacted audit and leak-free responses verified');
}