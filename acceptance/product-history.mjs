// M35.B installed history: durable list, literal title-only search, rename,
// archive, tombstone delete. Staged after M34 once the lead granted all six
// chat grants on both employees. Run 1 ends archived; run 2 proves recovery
// then deletes. Synthetic markers only; nothing sensitive is echoed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const uuid = () => randomUUID();
const prompt = text => ({ key: uuid(), text, mode: 'chat', model: 'local' });
// Literal title: % and _ stay literal; search must never reach prompt text.
const TITLE = 'Q3 100%_sure';
const NEEDLE = 'needleprompt';
const GRANTS = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send',
  'chat.search', 'chat.personal.update', 'chat.personal.delete'];
const LEAK = /(?:\/state\/|\/home\/|\/tmp\/|\/opt\/|\/var\/|sessionId|native|cwd|preset|workspace|sqlite|reasoning)/i;

export async function exerciseHistory({ run, sign, me, api, origin, policy, save, audit }) {
  async function respond(request, status, route) {
    const response = await request;
    assert.match(response.headers.get('cache-control') ?? '', /no-store/, route);
    if (status >= 400) assert.equal(response.headers.has('set-cookie'), false, route);
    assert.equal(response.status, status, `${route}: ${response.status} expected ${status}`);
    if (status === 204) return assert.equal(await response.text(), '', `${route}: body on 204`);
    const text = await response.text();
    assert.ok(!LEAK.test(text), 'private data in response');
    const value = JSON.parse(text);
    if (status >= 400) {
      assert.deepEqual(Object.keys(value).sort(), ['code', 'request', 'version'], route);
      assert.equal(value.request, response.headers.get('x-request-id'), 'correlated error');
    }
    return value;
  }
  const get = (route, cookie, status = 200) => respond(api(route, cookie), status, 'GET ' + route);
  // Every POST carries a fresh /me csrf.
  const act = async (route, cookie, body, status = 204) => respond(api(route, cookie,
    { origin: origin(), 'x-csrf': (await me(cookie)).csrf, 'content-type': 'application/json' },
    JSON.stringify(body ?? {})), status, 'POST ' + route);
  const search = (cookie, body, status = 200) => act('conversations/search', cookie, body, status);
  const found = async (cookie, body) => (await search(cookie, body)).items.map(item => item.id);
  const listed = async cookie => (await get('conversations', cookie)).items;
  const own = (items, id) => items.find(item => item.id === id);
  const events = (cookie, id) => api(`conversations/${id}/events`, cookie, { accept: 'text/event-stream' });
  const parse = text => {
    assert.ok(!LEAK.test(text));
    return text.split('\n\n').filter(block => block.trim()).map(block =>
      JSON.parse(block.split('\n').find(line => line.startsWith('data: ')).slice(6)));
  };
  const settled = async (cookie, id) => {
    const response = await events(cookie, id);
    assert.equal(response.status, 200);
    assert.equal(parse(await response.text()).at(-1).status, 'completed', 'turn never settled');
  };
  // Hold a turn open at its first running frame, then stop reading it.
  async function holding(cookie, id) {
    const reader = (await events(cookie, id)).body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      assert.equal(done, false, 'stream closed before a running frame');
      buffer += value;
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const data = buffer.slice(0, cut).split('\n').find(line => line.startsWith('data: '));
        buffer = buffer.slice(cut + 2);
        if (data && JSON.parse(data.slice(6)).status === 'running') return reader.cancel();
      }
    }
  }
  const mutate = async (id, cookie, status) => {
    for (const [route, body] of [['rename', { title: 'x' }], ['archive', { archived: true }], ['delete', { confirm: id }]]) {
      await act(`conversations/${id}/${route}`, cookie, body, status);
    }
  };
  let carried;
  await run(async () => {
    const cookie = await sign('alice');
    assert.ok((await listed(cookie)).length > 0, 'prior histories must exist');
    const first = prompt(`history probe ${NEEDLE}`);
    const id = (await act('conversations', cookie, first, 202)).id;
    await settled(cookie, id);
    carried = { id, first };
    const rename = (body, status = 204) => act(`conversations/${id}/rename`, cookie, body, status);
    await rename({ title: `  ${TITLE}  ` });
    assert.deepEqual(own(await listed(cookie), id), { id, status: 'completed', title: TITLE, archived: false });
    assert.equal((await search(cookie, { q: '', archived: false })).next, null, 'empty page cursor');
    assert.deepEqual(await found(cookie, { q: '100%_SURE', archived: false }), [id], 'case-insensitive');
    assert.deepEqual(await found(cookie, { q: '%sure', archived: false }), [], '% is not a wildcard');
    assert.deepEqual(await found(cookie, { q: NEEDLE, archived: false }), [], 'never searches prompts');
    assert.ok((await found(cookie, { q: '', archived: false })).includes(id));
    await search(cookie, { q: '', archived: false, after: uuid() }, 404);
    for (const body of [{ q: 'x'.repeat(101), archived: false }, { q: 7, archived: false }, { q: 'ok' },
      { archived: false }, { q: 'ok', archived: 'yes' }, { q: 'ok', archived: false, after: 'nope' }]) {
      await search(cookie, body, 400);
    }
    for (const body of [{}, { title: '' }, { title: '   ' }, { title: 'x'.repeat(101) }, { title: 7 },
      { title: 'ok', extra: 1 }]) await rename(body, 400);
    await rename({ title: 'invalid\u0000title' }, 400);
    for (const body of [{}, { archived: 'yes' }, { archived: 1 }]) {
      await act(`conversations/${id}/archive`, cookie, body, 400);
    }
    const others = (await listed(cookie)).filter(item => item.id !== id);
    const del = body => act(`conversations/${id}/delete`, cookie, body, 400);
    await del({});
    await del({ confirm: uuid() });
    await del({ confirm: others[0].id });
    // The receipt can precede native pre-step. Stop immediately, without
    // waiting for a draft; cancellation must also survive a cold read.
    const early = await act('conversations', cookie, prompt('cancel'), 202);
    await act(`conversations/${early.id}/cancel`, cookie, { attempt: early.attempt });
    const stopped = parse(await (await events(cookie, early.id)).text()).at(-1);
    assert.equal(stopped.status, 'aborted');
    assert.equal(stopped.draft, '');
    assert.ok(stopped.messages.every(m => m.role === 'user' && m.text === 'cancel'));
    const cold = await get(`conversations/${early.id}/history`, cookie);
    assert.equal(cold.status, 'aborted');
    assert.deepEqual(cold.messages, stopped.messages);
    console.log('Immediate Stop: native abort and cold replay without a fabricated answer passed');
    // No mutation lands while a turn is running.
    const { id: busy, attempt } = await act('conversations', cookie, prompt('cancel'), 202);
    await holding(cookie, busy);
    for (const [route, body] of [['rename', { title: 'late' }], ['archive', { archived: true }],
      ['delete', { confirm: busy }]]) await act(`conversations/${busy}/${route}`, cookie, body, 409);
    await act(`conversations/${busy}/cancel`, cookie, { attempt });
    assert.equal(parse(await (await events(cookie, busy)).text()).at(-1).status, 'aborted');
    // Archived: readable, searchable, not sendable, restorable.
    await act(`conversations/${id}/archive`, cookie, { archived: true });
    assert.ok(!own(await listed(cookie), id), 'archived leaves the active list');
    assert.equal((await get(`conversations/${id}/history`, cookie)).status, 'completed');
    assert.ok((await found(cookie, { q: '100%_sure', archived: true })).includes(id));
    await act(`conversations/${id}/messages`, cookie, prompt('while archived'), 409);
    await act(`conversations/${id}/archive`, cookie, { archived: false });
    assert.ok(own(await listed(cookie), id), 'restore returns it');
    // Foreign tenants and the administrator cannot mutate or see the scope.
    for (const [who, status] of [['bob', 404], ['admin', 403]]) {
      const foreign = await sign(who);
      await mutate(id, foreign, status);
      if (who === 'bob') assert.ok(!(await found(foreign, { q: '', archived: false })).includes(id));
      else await search(foreign, { q: '', archived: false }, 403);
    }
    // Removing one permission must leave unrelated operations usable.
    const reduce = grants => { for (const t of policy.tenants) { t.enabled = grants; t.roles[0].allow = grants; } save(); };
    reduce(GRANTS.filter(g => g !== 'chat.personal.delete'));
    const editor = await sign('alice');
    await act(`conversations/${id}/delete`, editor, { confirm: id }, 403);
    await act(`conversations/${id}/rename`, editor, { title: TITLE });
    reduce(GRANTS.filter(g => g !== 'chat.personal.update'));
    const reader = await sign('alice');
    await act(`conversations/${id}/archive`, reader, { archived: true }, 403);
    assert.deepEqual(await found(reader, { q: TITLE, archived: false }), [id]);
    reduce(['chat.personal.read']);
    const limited = await sign('alice');
    assert.deepEqual((await get('capabilities', limited)).actions, ['chat.personal.read']);
    assert.ok(own(await listed(limited), id), 'read survives revocation');
    await search(limited, { q: '', archived: false });
    await search(limited, { q: '100', archived: false }, 403);
    await mutate(id, limited, 403);
    reduce([]);
    const denied = await sign('alice');
    await get(`conversations/${id}/history`, denied, 403);
    await get('conversations', denied, 403);
    reduce(GRANTS);
    const back = await sign('alice');
    assert.equal((await get(`conversations/${id}/history`, back)).messages[0].text, first.text);
    await act(`conversations/${id}/rename`, back, { title: `  ${TITLE}  ` });
    await act(`conversations/${id}/archive`, back, { archived: true });
    console.log('Run 1: rename, literal scoped search, conflicts, archived denial and grant revocation passed');
  });
  await run(async () => {
    const cookie = await sign('alice');
    const { id, first } = carried;
    assert.ok(!own(await listed(cookie), id), 'archived stays out of the active list');
    assert.deepEqual((await search(cookie, { q: '100%_sure', archived: true }))
      .items.find(item => item.id === id), { id, status: 'completed', title: TITLE, archived: true },
    'recovered after restart');
    assert.equal((await get(`conversations/${id}/history`, cookie)).status, 'completed');
    await act(`conversations/${id}/archive`, cookie, { archived: false });
    assert.ok((await listed(cookie)).some(item => item.id === id), 'restore after restart');
    await act(`conversations/${id}/delete`, cookie, { confirm: id });
    // Tombstoned: direct reads, lists, searches and mutations all deny.
    await get(`conversations/${id}/history`, cookie, 404);
    assert.ok(!(await listed(cookie)).some(item => item.id === id));
    for (const body of [{ q: '', archived: false }, { q: '100%_sure', archived: true }, { q: '100%_sure', archived: false }]) {
      assert.ok(!(await search(cookie, body)).items.some(item => item.id === id), 'tombstone escaped search');
    }
    await mutate(id, cookie, 404);
    // A replayed send key must not resurrect or duplicate the tombstone.
    const replay = await api('conversations', cookie, { origin: origin(), 'x-csrf': (await me(cookie)).csrf,
      'content-type': 'application/json' }, JSON.stringify(first));
    assert.ok(replay.status === 404 || replay.status === 409, `replayed key: ${replay.status}`);
    await get(`conversations/${id}/history`, cookie, 404);
    assert.ok(!(await listed(cookie)).some(item => item.id === id), 'no duplicate created');
    console.log('Run 2: restart recovery, restore, tombstone delete and replay denial passed');
  });
  // --- Audit stays redacted -------------------------------------------------
  const rows = readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const log = rows.map(row => JSON.stringify(row)).join('\n');
  for (const value of [TITLE, NEEDLE, '%sure', 'while archived']) {
    assert.ok(value && !log.includes(value), 'conversation content reached the audit log');
  }
  for (const action of ['rename', 'archive', 'delete', 'search']) {
    assert.ok(rows.some(row => row.action === `chat.${action}` && row.status < 300), `missing ${action} audit`);
  }
  const fields = ['time', 'action', 'status', 'actor', 'tenant', 'revision', 'request', 'resource'];
  assert.ok(rows.every(row => Object.keys(row).every(key => fields.includes(key))), 'unexpected audit field');
  console.log('History effects audited without titles, prompts or queries');
}
