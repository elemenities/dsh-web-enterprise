// One disposable M34 personal store, not an importer or a live backup API.
// run() resolves only after the supported launcher has stopped. The original
// generation stays offline while two independent copies are opened in turn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const policyFile = dir => join(dir, 'policy.json');
const catalog = dir => join(dir, 'chat/catalog.sqlite');
const patch = profile => join(profile, 'cordis.patch.yml');

export async function exerciseCheckpoint({ run, sign, api, env, rollback, profile, fixtureState,
  binding, prompt, post, history, terminal }) {
  const original = { chat: env.DSH_ENTERPRISE_CHAT, policy: env.DSH_ENTERPRISE_POLICY };
  const generations = [];
  function fresh() {
    const dir = mkdtempSync(join(process.env.ROOT, 'work/checkpoint-'));
    generations.push(dir);
    env.DSH_ENTERPRISE_CHAT = join(dir, 'chat');
    env.DSH_ENTERPRISE_POLICY = policyFile(dir);
    mkdirSync(env.DSH_ENTERPRISE_CHAT);
    return dir;
  }
  const source = fresh();
  const files = ['policy.json', 'policy.json.audit', 'cordis.patch.yml', 'chat/catalog.sqlite'];
  let id, key, session, stale;
  function seal(dir) {
    const store = join(dir, 'chat');
    for (const file of files) {
      const path = join(dir, file);
      const stat = lstatSync(path);
      assert.ok(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path, 'unsafe checkpoint member');
    }
    const db = new DatabaseSync(catalog(dir), { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      const rows = db.prepare('SELECT * FROM conversations').all();
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual([row.id, row.status, row.published], [id, 'completed', 1]);
      assert.equal(db.prepare('SELECT count(*) n FROM receipts WHERE id=?').get(id).n, 1);
      key ??= binding(row);
      session ??= row.session;
      assert.equal(binding(row), key);
    } finally { db.close(); }
    // No WAL, extra binding, scratch directory or ephemeral mount can enter.
    assert.deepEqual(readdirSync(store).sort(), ['catalog.sqlite', key].sort());
    const state = join(store, key, 'state');
    assert.equal(realpathSync(state), state);
    assert.deepEqual(readdirSync(join(store, key)), ['state']);
    const inspect = (...args) => fixtureState(store, key, ['/usr/bin/find', '/state', ...args]).toString();
    assert.equal(inspect('!', '-type', 'd', '!', '(', '-type', 'f', '-links', '1', ')'), '');
    assert.equal(inspect('-name', 'session.v4.jsonl.zstd').trim(),
      `/state/dsh/sessions/--state-work--/${session}/session.v4.jsonl.zstd`);
    return { hashes: files.map(file => digest(join(dir, file))),
      dirs: inspect('-type', 'd').trim().split('\n').sort(),
      native: inspect('-type', 'f', '-exec', '/usr/bin/sha256sum', '{}', '+').trim().split('\n').sort() };
  }
  function restore(expected, installation) {
    const dir = fresh();
    for (const file of files) copyFileSync(join(source, file), join(dir, file));
    assert.equal(digest(patch(installation)), digest(join(dir, 'cordis.patch.yml')));
    const root = join(dir, 'chat', key);
    mkdirSync(root);
    const state = join(root, 'state');
    mkdirSync(state);
    mkdirSync(join(state, 'dsh/profiles'), { recursive: true });
    mkdirSync(join(state, 'work'));
    execFileSync('/usr/bin/setfacl', ['-m', 'u:41001:rwx', state, join(state, 'dsh')]);
    execFileSync('/usr/bin/setfacl', ['-m', 'u:41001:rx', join(state, 'work'), join(state, 'dsh/profiles')]);
    fixtureState(join(dir, 'chat'), key, ['/usr/bin/cp', '-R', '/snapshot/.', '/state/'], true, join(source, 'chat'));
    assert.deepEqual(seal(dir), expected, 'stopped copy mismatch');
    return dir;
  }
  async function append(cookie, text) {
    const receipt = await post(cookie, prompt(text), id ? `conversations/${id}/messages` : 'conversations');
    id ??= receipt.id;
    assert.equal(receipt.id, id);
    const view = await terminal(cookie, id);
    assert.equal(view.status, 'completed');
    assert.equal(view.messages.at(-1).text, `reply:${text}`);
  }
  const reconcile = dir => {
    const file = policyFile(dir);
    const policy = JSON.parse(readFileSync(file));
    const account = policy.tenants.find(t => t.id === 'south').accounts.find(a => a.subject === 'bob');
    assert.equal(account.disabled, false);
    account.disabled = true;
    policy.revision++;
    writeFileSync(file + '.new', JSON.stringify(policy), { flag: 'wx', mode: 0o600 });
    renameSync(file + '.new', file);
  };
  try {
    copyFileSync(original.policy, policyFile(source));
    copyFileSync(original.policy + '.audit', policyFile(source) + '.audit');
    copyFileSync(patch(rollback.profile), join(source, 'cordis.patch.yml'));
    await run(async () => {
      stale = await sign('alice');
      await append(stale, 'checkpoint');
      assert.equal((await api(`conversations/${id}/history`, await sign('bob'))).status, 404);
    }, rollback);
    const captured = performance.now();
    const expected = seal(source);
    const candidate = restore(expected, profile);
    const checkpoint = ['checkpoint', 'reply:checkpoint'];
    await run(async () => {
      assert.equal((await api('me', stale)).status, 401);
      const alice = await sign('alice');
      assert.deepEqual((await history(alice, id)).messages.map(m => m.text), checkpoint);
      await append(alice, 'later');
      const bob = await sign('bob');
      assert.equal((await api('me', bob)).status, 200);
      reconcile(candidate);
      assert.equal((await api('me', bob)).status, 401);
      await sign('bob', '', 403);
    });
    // Preserve the post-snapshot audit separately. Never rewind revocations
    // along with the one deliberately discarded synthetic write.
    const retained = digest(policyFile(candidate) + '.audit');
    assert.notEqual(retained, digest(policyFile(source) + '.audit'));
    const stopped = performance.now();
    const restored = restore(expected, rollback.profile);
    reconcile(restored);
    assert.equal(digest(policyFile(restored)), digest(policyFile(candidate)));
    let ready;
    await run(async () => {
      assert.equal((await api('me', stale)).status, 401);
      await sign('bob', '', 403);
      const alice = await sign('alice');
      assert.deepEqual((await history(alice, id)).messages.map(m => m.text), checkpoint);
      ready = performance.now();
      await append(alice, 'restored');
    }, rollback);
    assert.equal(digest(policyFile(candidate) + '.audit'), retained);
    assert.deepEqual(seal(source), expected, 'original checkpoint changed');
    console.log(`M34 → candidate → M34: one discarded turn, window ${(stopped - captured).toFixed(1)} ms, authenticated restore ${(ready - stopped).toFixed(1)} ms`);
  } finally {
    env.DSH_ENTERPRISE_CHAT = original.chat;
    env.DSH_ENTERPRISE_POLICY = original.policy;
    for (const dir of generations) {
      const store = join(dir, 'chat');
      for (const entry of readdirSync(store)) {
        const state = join(store, entry, 'state');
        if (/^[a-f0-9]{64}$/.test(entry) && existsSync(state) && realpathSync(state) === state) {
          fixtureState(store, entry, ['/usr/bin/find', '/state', '-mindepth', '1', '-delete'], true);
          assert.deepEqual(readdirSync(state), [], 'private native state remained after cleanup');
        }
      }
    }
  }
}
