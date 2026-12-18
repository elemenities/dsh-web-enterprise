// M36.B QA: offline migration of a synthetic legacy local-account tree, driven only through the installed package's
// own lib/offline.mjs and the pinned runtime's @deepseek-ai/dsh-session. No provider, listener, network or mock.
// Staged beside the runtime under $ROOT/work (umask 077), never in the live home.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const { ROOT: root, CLI: cli } = process.env;
const encode = value => JSON.stringify(value) + '\n';
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const unit = (dir, name) => join(dir, 'dsh/storages', `${name}.json`);
const log = (dir, id) => join(dir, 'dsh/sessions', id, 'session.v4.jsonl.zstd');
const parse = bytes => zstdDecompressSync(bytes).toString('utf8').trimEnd().split('\n').map(JSON.parse);
const GRANTS = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send', 'chat.personal.update', 'chat.personal.delete', 'chat.search'];

// Synthetic identities. User IDs are UUIDs, never usernames: only the explicit username field is carried.
function fixture({ sample, passwordHash, work, buildForkSeed }) {
  const [record, ...events] = parse(sample);
  const header = { ...record }; delete header.type;
  assert.deepEqual([record.type, header.version, header.agentPreset, header.cwd], ['session', 4, 'chat', '/state/work']);
  const dir = join(work, `legacy-${randomUUID()}`);
  const created = new Date(header.createdAt).toISOString();
  const ids = Object.fromEntries(['alice', 'bob', 'disabled', 'carol'].map(name => [name, randomUUID()]));
  const account = (username, displayName, roles, disabled) => ({ username, displayName, roles, disabled, passwordHash, createdAt: created, updatedAt: created });
  const group = randomUUID(), project = randomUUID(), personal = header.id, parent = randomUUID(), child = randomUUID();
  // One recorded preset selection before the first turn, never a stale header. The genuine captured history stays
  // verbatim as the personal session; the assigned pair is re-recorded from its own evidence.
  const selected = [{ seq: 0, type: 'agent-preset/selected', time: header.createdAt, data: { agentPreset: 'chat' } },
    ...events.map((event, seq) => ({ ...event, seq: seq + 1 }))];
  const put = (tree, id, cwd, body, extra = {}) => { mkdirSync(join(tree, 'dsh/sessions', id), { recursive: true });
    writeFileSync(log(tree, id), zstdCompressSync(Buffer.from([{ type: 'session', ...header, id, cwd, ...extra }, ...body].map(e => JSON.stringify(e)).join('\n') + '\n'))); };
  const shared = { ownerId: ids.alice, visibility: 'group-shared', groupId: group, createdAt: created };
  const stamp = { createdAt: created, updatedAt: created };
  const bearer = randomBytes(32).toString('hex');
  const tables = {
    auth: { unit: { name: 'auth', version: 1 }, global: { seeded: true }, tables: {
      users: { [ids.alice]: account('alice', 'Alice', ['member'], false), [ids.bob]: account('bob', 'Bob', ['member'], false), [ids.disabled]: account('disabled', 'Dana', ['member'], true), [ids.carol]: account('carol', 'Carol', ['auditor'], false) },
      roles: { member: { label: 'Member', builtIn: true, permissions: ['group.create', 'session.read.shared'] }, auditor: { label: 'Auditor', builtIn: false, permissions: ['admin.access', 'users.manage', 'session.read.all'] } },
      groups: { [group]: { name: 'Fixture', ownerId: ids.alice, memberIds: [ids.alice, ids.bob, ids.carol, ids.disabled], ...stamp } },
      login_sessions: { [createHash('sha256').update(bearer).digest('hex')]: {
        userId: ids.alice, createdAt: created, lastSeenAt: created, expiresAt: new Date(header.createdAt + 86400000).toISOString() } } } },
    session_access: { unit: { name: 'session_access', version: 3 }, global: null, tables: { session_owners: { [personal]: { ownerId: ids.bob, visibility: 'personal-private', createdAt: created }, [parent]: shared, [child]: shared },
      workspace_access: { [project]: { kind: 'group', groupId: group, assignedAt: created, assignedBy: ids.alice } } } },
    workspace: { unit: { name: 'workspace', version: 2 }, global: { initialized: true, workspaceIds: [project], archivedSessionIds: [parent], pinnedSessionIds: [personal] }, tables: { workspaces: { [project]: { path: '/state/project', title: 'Fixture', sessionIds: [parent, child], ...stamp } } } },
  };
  // A second copy is rebuilt from the same tables so conflicts stay isolated.
  const rebuild = tree => {
    for (const path of ['dsh/storages', 'project', 'dsh/attachments', `dsh/sessions/${personal}`]) mkdirSync(join(tree, path), { recursive: true });
    for (const [name, document] of Object.entries(tables)) writeFileSync(unit(tree, name), encode(document));
    writeFileSync(log(tree, personal), sample);
    put(tree, parent, '/state/project', selected);
    put(tree, child, '/state/project', buildForkSeed(selected, selected.length - 1), { isSeeded: true, parentSession: parent, origin: 'side' });
    for (const path of ['project/artifact.bin', 'dsh/attachments/example.bin']) writeFileSync(join(tree, path), randomBytes(120));
    writeFileSync(join(tree, 'dsh/preferences.json'), '{"theme":"dark"}');
  };
  rebuild(dir);
  const copy = join(work, `conflict-${randomUUID()}`);
  rebuild(copy);
  return { dir, copy, ids, group, personal, parent, child, header, tables, bearer };
}

export async function exerciseMigration({ offline, sample, password, passwordHash, authenticate }) {
  assert.equal(process.cwd(), join(root, 'runtime'), 'stage inside the pinned runtime');
  assert.equal(cli, join(root, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js'));
  const work = mkdtempSync(join(root, 'work/offline-'));
  const runtime = createRequire(join(root, 'runtime/package.json'));
  const { buildForkSeed } = await import(runtime.resolve('@deepseek-ai/dsh-session'));
  // The installed bundle has no nested DSH peers. Run its exact offline
  // module beside the qualified runtime, outside either writable profile.
  const staged = resolve('offline.mjs');
  copyFileSync(offline, staged);
  assert.ok(readFileSync(offline).equals(readFileSync(staged)));
  const { plan, migrate, manifest, Quarantine } = await import(staged);
  const source = fixture({ sample, passwordHash, work, buildForkSeed });
  const { ids, personal, parent, child, group, header, tables } = source;
  const scope = { tenant: randomUUID(), runtime: randomUUID(), store: randomUUID() };
  const sub = name => createHash('sha256').update(JSON.stringify([scope.tenant, scope.runtime, scope.store, 'local', ids[name]])).digest('hex');
  const target = join(work, `target-${randomUUID()}`), before = manifest(source.dir), shared = [child, parent].sort();
  const edit = (name, change) => { const d = read(unit(source.copy, name)); change(d.tables); writeFileSync(unit(source.copy, name), encode(d)); };
  const restore = name => writeFileSync(unit(source.copy, name), readFileSync(unit(source.dir, name)));
  const fresh = prefix => { const path = join(work, `${prefix}-${randomUUID()}`); mkdirSync(path); return path; };
  const denied = (rows, name) => rows.every(row => !row.reader.includes(sub(name)) && !row.writer.includes(sub(name)));
  const quarantined = (dir, reason) => assert.throws(() => plan(dir, scope), reason);
  try {
    // Dry run: no target, no source mutation, and every ACL compared per user.
    const dry = plan(source.dir, scope);
    assert.equal(existsSync(target), false);
    assert.deepEqual(dry.unmigrated, { agent: true, automation: true, administration: true, codeReview: true, contentAudit: true, file: true, plugin: true, project: true, temporaryChat: true, terminal: true });
    assert.deepEqual(dry.metadata.dropped, ['admin.access', 'group.create', 'session.read.all', 'session.read.shared', 'users.manage']);
    const talk = id => dry.metadata.conversations.find(row => row.native === id);
    assert.deepEqual([talk(personal).lifecycle, talk(parent).lifecycle, talk(child).parent, talk(child).locked, talk(child).inheritedEventCount > 0], ['active', 'archived', parent, true, true]);
    assert.deepEqual(dry.metadata.projects[0].sessions, shared);
    const effective = name => dry.effective.find(row => row.subject === sub(name));
    assert.deepEqual(effective('alice'), { subject: sub('alice'), active: true, read: shared, write: shared });
    assert.deepEqual(effective('bob'), { subject: sub('bob'), active: true, read: [personal, ...shared].sort(), write: [personal] });
    assert.deepEqual(effective('carol'), { subject: sub('carol'), active: true, read: shared, write: [] });
    assert.deepEqual(effective('disabled'), { subject: sub('disabled'), active: false, read: [], write: [] });
    for (const role of dry.policy.tenants[0].roles) assert.deepEqual(role.allow, GRANTS);
    const planned = dry.policy.tenants[0].accounts;
    assert.deepEqual([planned.some(a => a.adminApproved), !!planned.find(a => a.subject === sub('carol')).groups.length], [false, true]);
    assert.ok(denied(dry.access, 'disabled'));
    assert.notEqual(plan(source.dir, { ...scope, tenant: randomUUID() }).digest, dry.digest);
    mkdirSync(target);
    // Interruption activates nothing; the retry against the same mapping finishes.
    const options = { digest: dry.digest, revoked: [ids.bob] };
    assert.throws(() => migrate(source.dir, target, scope, { digest: dry.digest }), /invalid revoked list/);
    assert.throws(() => migrate(source.dir, target, scope, { ...options, interrupt: true }), /interrupted before activation/);
    assert.equal(existsSync(join(target, 'active.json')), false);
    const candidate = migrate(source.dir, target, scope, options);
    assert.equal(candidate.generation, 'candidate');
    assert.deepEqual(read(candidate.active), { generation: 'candidate', ...options });
    assert.deepEqual(read(candidate.access).find(r => r.session === personal), { session: personal, reader: [], writer: [] });
    assert.deepEqual(read(candidate.access).find(r => r.session === child), {
      session: child, reader: [sub('alice'), sub('carol')].sort(), writer: [sub('alice')] });
    for (const name of ['bob', 'disabled']) { const a = read(candidate.policy).tenants[0].accounts.find(x => x.subject === sub(name)); assert.deepEqual([a.disabled, a.groups], [true, []], name); }
    assert.ok(denied(read(candidate.access), 'bob'));
    // Idempotence: a repeat changes no byte and returns the same generation.
    const staged = manifest(target);
    assert.deepEqual(migrate(source.dir, target, scope, options), candidate);
    assert.deepEqual(manifest(target), staged);
    assert.deepEqual(manifest(source.dir), before, 'migration changed the source');
    // A rollback carrying fewer revocations is refused; a full one restores.
    const fewer = fresh('fewer');
    migrate(source.dir, fewer, scope, options);
    assert.throws(() => migrate(source.dir, fewer, scope, { digest: dry.digest, revoked: [], rollback: true }), /lost revocation/);
    assert.equal(read(join(fewer, 'active.json')).generation, 'candidate');
    assert.equal(migrate(source.dir, fewer, scope, { ...options, rollback: true }).generation, 'restored');
    assert.throws(() => migrate(source.dir, fewer, scope, options), /rollback already committed/);
    assert.deepEqual(read(join(fewer, 'active.json')), { generation: 'restored', ...options });
    const restored = read(unit(join(fewer, 'restored'), 'auth')).tables;
    assert.ok(restored.users[ids.bob].disabled);
    assert.deepEqual(restored.login_sessions, {});
    assert.ok(denied(read(join(fewer, 'restored/access.json')), 'bob'), 'rollback reopened a revoked bearer');
    // Refusals on separate disposable targets: overlap, stale identity, forgery.
    assert.throws(() => migrate(source.dir, work, scope, options), /overlapping/);
    assert.throws(() => migrate(source.dir, fresh('stale'), scope, { ...options, digest: randomBytes(32).toString('hex') }), /stale digest/);
    assert.throws(() => migrate(source.dir, fresh('forged'), scope, { ...options, revoked: ['nobody'] }), /revoked unknown account/);
    // Interrupt leaves a staged generation with no pointer; tamper it, then retry.
    const corrupt = fresh('corrupt');
    assert.throws(() => migrate(source.dir, corrupt, scope, { ...options, interrupt: true }), Quarantine);
    assert.equal(existsSync(join(corrupt, 'candidate')), true);
    writeFileSync(join(corrupt, 'candidate/project/artifact.bin'), randomBytes(32));
    assert.throws(() => migrate(source.dir, corrupt, scope, options), /staged evidence changed/);
    assert.deepEqual([existsSync(join(corrupt, 'active.json')), isDeepStrictEqual(manifest(source.dir), before)], [false, true]);
    // Ambiguous evidence quarantines the whole graph before any target exists.
    edit('session_access', t => { delete t.session_owners[parent]; });
    quarantined(source.copy, /ownership ledger/); restore('session_access');
    edit('auth', t => { t.groups[group].memberIds = [ids.carol]; });
    quarantined(source.copy, /quarantine/i); restore('auth');
    edit('auth', t => { t.users[ids.carol].passwordHash = 'scrypt$16384$8$1$c2FsdA==$aGFzaA=='; });
    quarantined(source.copy, /invalid account/); restore('auth');
    // Retention: bearer table emptied; identities, roles, membership, files and preferences kept.
    const kept = read(unit(candidate.tree, 'auth')).tables;
    assert.deepEqual([kept.login_sessions, kept.roles, kept.groups], [{}, tables.auth.tables.roles, tables.auth.tables.groups]);
    assert.ok(kept.users[ids.alice].passwordHash === passwordHash && kept.users[ids.bob].disabled);
    for (const name of ['workspace', 'session_access']) assert.deepEqual(read(unit(candidate.tree, name)), tables[name]);
    assert.equal(readFileSync(join(candidate.tree, 'dsh/preferences.json'), 'utf8'), '{"theme":"dark"}');
    for (const path of ['project/artifact.bin', 'dsh/attachments/example.bin']) assert.ok(readFileSync(join(candidate.tree, path)).equals(readFileSync(join(source.dir, path))), path);
    // Ancestry survives byte for byte, including the inherited fork prefix.
    const lineage = parse(readFileSync(log(candidate.tree, child))), parentLog = parse(readFileSync(log(candidate.tree, parent)));
    assert.deepEqual(lineage[0], { type: 'session', ...header, id: child, cwd: '/state/project', isSeeded: true, parentSession: parent, origin: 'side' });
    const cut = lineage.findLastIndex((e, i) => i > 0 && e.type === 'session/end-seed' && e.data?.inherited === true);
    assert.ok(cut > 1 && isDeepStrictEqual(lineage.slice(1, cut), parentLog.slice(1, cut)), 'inherited fork prefix changed');
    // Exercise a copy of the candidate policy without activating imported content.
    await authenticate(candidate.policy, source.bearer, sub('alice'));
    assert.ok(password && /^scrypt\$16384\$8\$1\$/.test(passwordHash), 'synthetic credential material only');
    if (process.env.REQUEST === 'release') {
      // The child exits after durable activation but before acknowledging it.
      const lost = fresh('ack-lost');
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { migrate } from './offline.mjs';
        migrate(...JSON.parse(process.argv[1]));
        process.exit(73);
      `, JSON.stringify([source.dir, lost, scope, options])], { timeout: 10_000, stdio: 'ignore' });
      assert.equal(result.status, 73, 'activation did not reach the lost acknowledgement boundary');
      assert.deepEqual(read(join(lost, 'active.json')), { generation: 'candidate', ...options });
      const sealed = manifest(lost);
      assert.equal(migrate(source.dir, lost, scope, options).generation, 'candidate');
      assert.deepEqual(manifest(lost), sealed, 'retry changed activated bytes');

      // A torn rollback may leave a staged tree but must not move the pointer.
      const revoked = [ids.bob, ids.carol].sort();
      const undo = { digest: dry.digest, revoked, rollback: true };
      const retained = manifest(candidate.tree);
      assert.throws(() => migrate(source.dir, target, scope, { ...undo, interrupt: true }), /interrupted before activation/);
      assert.deepEqual(read(candidate.active), { generation: 'candidate', ...options });
      assert.deepEqual(manifest(candidate.tree), retained);
      const back = migrate(source.dir, target, scope, undo);
      assert.deepEqual(read(back.active), { generation: 'restored', digest: dry.digest, revoked });
      const auth = read(unit(back.tree, 'auth')).tables;
      assert.deepEqual(auth.login_sessions, {});
      assert.deepEqual([auth.groups, auth.roles], [tables.auth.tables.groups, tables.auth.tables.roles]);
      for (const name of ['bob', 'carol']) {
        assert.equal(auth.users[ids[name]].disabled, true);
        assert.ok(denied(read(back.access), name));
      }
      for (const file of ['dsh/preferences.json', 'project/artifact.bin', 'dsh/attachments/example.bin']) {
        assert.ok(readFileSync(join(back.tree, file)).equals(readFileSync(join(source.dir, file))), file);
      }
      for (const id of [personal, ...shared]) assert.ok(readFileSync(log(back.tree, id)).equals(readFileSync(log(source.dir, id))));
      await authenticate(back.policy, source.bearer, sub('alice'), ['carol']);
      assert.deepEqual(manifest(source.dir), before);
      console.log('Offline post-activation exit, exact retry, interrupted rollback and two revoked logins passed');
    }
    console.log(`Offline migration: ${before.length} entries; candidate, restored and reconciled generations verified`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}