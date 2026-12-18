// Real, disposable launcher and workers only. Identify the one fixture container
// by both the launch label and the hashed binding before injecting a failure.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { zstdDecompressSync } from 'node:zlib';

const prompt = text => ({ key: randomUUID(), text, mode: 'chat', model: 'local' });
const binding = ({ tenant, owner, session }) => createHash('sha256').update(JSON.stringify([tenant, owner, session])).digest('hex');
const docker = (...args) => execFileSync(process.env.DSH_ENTERPRISE_DOCKER, ['--host', 'unix:///var/run/docker.sock', ...args],
  { timeout: 5000, encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export async function exerciseRecovery({ browser, run, sign, me, api, origin, store, rollback, fixtureState, revertPolicy, env, profile }) {
  const catalog = join(store, 'catalog.sqlite');
  function row(sql, ...args) {
    const db = new DatabaseSync(catalog, { readOnly: true, timeout: 1000 });
    try { return db.prepare(sql).get(...args); } finally { db.close(); }
  }
  const find = key => row(`SELECT c.* FROM conversations c JOIN receipts r USING(id) WHERE r.key=?`, key);
  const route = id => `conversations/${id}/history`;
  const post = async (cookie, input, path = 'conversations', status = 202) => {
    const response = await api(path, cookie, { origin: origin(), 'x-csrf': (await me(cookie)).csrf,
      'content-type': 'application/json' }, JSON.stringify(input));
    assert.equal(response.status, status, 'unexpected send result');
    return response.json();
  };
  const history = async (cookie, id) => {
    const response = await api(route(id), cookie);
    assert.equal(response.status, 200);
    return response.json();
  };
  const terminal = async (cookie, id) => {
    const response = await api(`conversations/${id}/events`, cookie);
    assert.equal(response.status, 200);
    const frames = (await response.text()).split('\n').filter(line => line.startsWith('data: '));
    return JSON.parse(frames.at(-1).slice(6));
  };
  const open = async subject => {
    const page = await browser.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto(origin());
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: subject }).click();
    await page.locator('#message').waitFor();
    return page;
  };
  const held = async (cookie, input = prompt('cancel'), onDraft) => {
    const receipt = await post(cookie, input);
    const stream = await api(`conversations/${receipt.id}/events`, cookie);
    assert.equal(stream.status, 200);
    let data = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      data += chunk;
      if (data.includes('"draft":"reply:"')) {
        onDraft?.();
        break;
      }
    }
    assert.ok(data.includes('"draft":"reply:"'), 'no live worker');
    return { input, receipt };
  };
  const failed = async (cookie, { input, receipt }) => {
    assert.deepEqual(await post(cookie, input), receipt, 'lost receipt allocated a new session');
    const view = await history(cookie, receipt.id);
    assert.equal(view.status, 'failed');
    assert.equal(view.draft, '');
    assert.deepEqual(view.messages.map(m => [m.role, m.text]), [['user', 'cancel']]);
    await post(cookie, prompt('no replay'), `conversations/${receipt.id}/messages`, 409);
    assert.equal(find(input.key).status, 'failed');
  };

  // Stop only our controller immediately after a live delta. The worker
  // finishes independently; prove the native terminal before killing its
  // suspended controller, leaving the claim without a catalog completion.
  let lost;
  await run(async (crash, suspend) => {
    const cookie = await sign('alice');
    try {
      lost = await held(cookie, prompt('durable before acknowledgement'), suspend);
      const claim = find(lost.input.key);
      assert.equal(claim.status, 'running');
      const read = (...cmd) => fixtureState(store, binding(claim), cmd);
      const log = read('/usr/bin/find', '/state/dsh/sessions', '-name', 'session.v4.jsonl.zstd').toString().trim();
      assert.ok(log.endsWith(`/${claim.session}/session.v4.jsonl.zstd`));
      const deadline = Date.now() + 8000;
      let terminal;
      do {
        const events = zstdDecompressSync(read('/usr/bin/cat', log)).toString().trimEnd().split('\n').map(JSON.parse);
        terminal = events.find(e => e.type === 'turn/end');
      } while (!terminal && Date.now() < deadline);
      assert.equal(terminal?.data.reason.kind, 'completed');
    } finally { crash(); }
  });
  await run(async () => {
    const cookie = await sign('alice');
    assert.equal(find(lost.input.key).status, 'failed', 'no speculative completion at boot');
    assert.deepEqual(await post(cookie, lost.input), lost.receipt);
    const view = await history(cookie, lost.receipt.id);
    assert.equal(view.status, 'completed');
    assert.deepEqual(view.messages.map(m => m.text), [lost.input.text, 'reply:' + lost.input.text]);
    assert.equal(find(lost.input.key).status, 'completed');
    assert.equal(row('SELECT count(*) n FROM recovery WHERE id=?', lost.receipt.id).n, 0);
    assert.equal((await history(cookie, lost.receipt.id)).cursor, view.cursor);
    console.log('Lost terminal acknowledgement: verified native completion without duplicate dispatch');
  });
  let stale, saved, interrupted, allocation;
  const abandoned = prompt('before publication');
  await run(async crash => {
    const cookie = stale = await sign('alice');
    const loss = await held(cookie);
    const name = 'dsh-chat-' + binding(find(loss.input.key));
    const launch = row('SELECT launch FROM controller WHERE slot=1').launch;
    const id = docker('ps', '--quiet', '--no-trunc', '--filter', `label=dsh.enterprise=${launch}`, '--filter', `name=^/${name}$`);
    assert.match(id, /^[0-9a-f]{64}$/);
    docker('kill', id);
    assert.equal((await terminal(cookie, loss.receipt.id)).status, 'failed');
    await failed(cookie, loss);
    console.log('Worker SIGKILL: one durable user message, no answer, no retry or open write');

    const page = await open('Alice');
    await page.locator('#message').fill('before restart');
    await page.locator('#message').press('Enter');
    await page.locator('article.assistant:not(.draft)').waitFor();
    saved = new URL(page.url()).hash.slice('#chat/'.length);
    assert.equal((await history(cookie, saved)).status, 'completed');
    interrupted = await Promise.all([held(cookie), held(await sign('bob'))]);
    await page.locator('#new-chat').click();
    await page.locator('#message').fill('cancel');
    await page.locator('#message').press('Enter');
    await page.locator('article.assistant.draft').waitFor();
    const watching = new URL(page.url()).hash.slice('#chat/'.length);
    // Do not poll SQLite while the fourth reservation is committing: a
    // concurrent reader can prevent the controller's exclusive commit lock.
    // The broker creates boot only after commit, before launching DSH.
    const existing = new Set(readdirSync(store));
    const request = post(cookie, abandoned).then(() => 'accepted', error => error);
    const deadline = Date.now() + 5000;
    let created;
    do {
      const outcome = await Promise.race([request, delay(5)]);
      if (outcome instanceof Error) throw outcome;
      assert.notEqual(outcome, 'accepted', 'fourth worker opened before crash injection');
      created = readdirSync(store).find(name => !existing.has(name) && /^[a-f0-9]{64}$/.test(name)
        && existsSync(join(store, name, 'boot')));
    } while (!created && Date.now() < deadline);
    assert.ok(created, 'fourth worker did not begin startup');
    allocation = find(abandoned.key);
    assert.equal(allocation?.published, 0);
    assert.ok(allocation.owner && allocation.tenant && allocation.session);
    assert.equal(created, binding(allocation));
    crash();
    assert.ok(await request instanceof TypeError, 'connection was not interrupted');
    await page.locator('#login').waitFor();
    assert.equal(await page.locator('#transcript article').count(), 0);
    await page.context().close();
    assert.equal(row('SELECT status FROM conversations WHERE id=?', watching).status, 'running');
  });
  await run(async () => {
    assert.equal((await api(route(saved), stale)).status, 401);
    assert.equal((await api('me', stale)).status, 401);
    const alice = await sign('alice'), bob = await sign('bob');
    assert.equal(find(abandoned.key).published, 0);
    assert.equal(find(abandoned.key).status, 'failed');
    assert.ok(!existsSync(join(store, binding(allocation))));
    await post(alice, abandoned, 'conversations', 404);
    assert.equal(find(abandoned.key).id, allocation.id);
    assert.equal(row(`SELECT count(*) n FROM conversations WHERE status='running'`).n, 0);
    await failed(alice, interrupted[0]);
    await failed(bob, interrupted[1]);
    assert.equal((await api(route(saved), bob)).status, 404);
    const other = await open('Bob');
    await other.goto(`${origin()}/#chat/${saved}`);
    await other.locator('#status').filter({ hasText: 'Could not load' }).waitFor();
    assert.equal(await other.locator('#transcript article').count(), 0);
    await other.context().close();
    const cold = await history(alice, saved);
    const path = `conversations/${saved}/messages`;
    await post(alice, { ...prompt('denied'), mode: 'standard' }, path, 400);
    const page = await open('Alice');
    await page.locator(`#history button[data-id="${saved}"]`).click();
    await page.locator('article.assistant').waitFor();
    await page.locator('#message').fill('after restart');
    await page.locator('#message').press('Enter');
    await page.locator('article.assistant:not(.draft)').nth(1).waitFor();
    await page.context().close();
    const staleCursor = `${saved}:${cold.attempt}:${cold.cursor}:0:completed`;
    const refused = await api(`conversations/${saved}/events`, alice, { 'last-event-id': staleCursor });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).code, 'stale_cursor');
    assert.deepEqual((await history(alice, saved)).messages.map(m => m.text),
      ['before restart', 'reply:before restart', 'after restart', 'reply:after restart']);
    console.log('Controller SIGKILL under load: unpublished cleanup, stale credentials/cursor, isolation and browser resume passed');
  });
  renameSync(catalog, catalog + '.held');
  try {
    await run(async () => {
      const cookie = await sign('alice');
      assert.deepEqual(await (await api('capabilities', cookie)).json(), { actions: [] });
      assert.equal((await api(route(saved), cookie)).status, 503);
      assert.ok(!existsSync(catalog), 'missing catalog was silently recreated');
    });
  } finally { renameSync(catalog + '.held', catalog); }
  // M34 knows only the original three grants. Restore the earlier policy
  // offline; both profiles use the same private catalog, never concurrently.
  revertPolicy();
  const deleted = row('SELECT id FROM history WHERE deleted=1').id;
  await run(async () => {
    const cookie = await sign('alice');
    assert.equal((await api(route(deleted), cookie)).status, 404);
    assert.equal((await api(route(saved), await sign('bob'))).status, 404);
    assert.equal((await history(cookie, saved)).messages.length, 4);
    await post(cookie, prompt('rollback'), `conversations/${saved}/messages`);
    const view = await terminal(cookie, saved);
    assert.equal(view.status, 'completed');
    assert.equal(view.messages.at(-1).text, 'reply:rollback');
  }, rollback);
  await run(async () => {
    const cookie = await sign('alice');
    assert.equal((await history(cookie, saved)).messages.length, 6);
    assert.equal((await api(route(deleted), cookie)).status, 404);
  });
  console.log('Missing catalog refused; installed M34 rollback, native continuation and M35 reopen passed');
  if (process.env.REQUEST === 'release') {
    const { exerciseCheckpoint } = await import('./product-checkpoint.mjs');
    await exerciseCheckpoint({ run, sign, api, env, rollback, profile, fixtureState, binding, prompt, post, history, terminal });
  }
}
