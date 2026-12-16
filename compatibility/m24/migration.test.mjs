import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { capture } from './capture.mjs';
import { dryRun, manifest, migrate, reconstructLog, sealSnapshot } from './migrate.mjs';

const root = process.env.M24_ROOT ? realpathSync(process.env.M24_ROOT) : process.env.M24_ROOT;
const runtime = createRequire(join(root, 'runtime/package.json'));
const { buildForkSeed } = await import(runtime.resolve('@deepseek-ai/dsh-session'));
const temp = () => mkdtempSync(join(root, 'work/migration-'));
const scope = { tenant: randomUUID(), store: randomUUID(), runtime: randomUUID() };
const unitFile = (dir, name) => join(dir, 'dsh/storages', name + '.json');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const unit = (dir, name, version, global, tables) => writeFileSync(unitFile(dir, name), JSON.stringify({ unit: { name, version }, global, tables }));
// Mount the shipped provider and public storage services against an expendable
// *second* copy. Auth startup can seed built-in roles even on a read path.
const source = mkdtempSync(join(root, 'runtime/reference-'));
cpSync(join(import.meta.dirname, '../../package.json'), join(source, 'package.json'));
for (const name of ['host', 'core']) {
  cpSync(join(import.meta.dirname, '../../lib', name), join(source, name), { recursive: true });
}

async function authenticate(dir, tokens) {
  const { Context } = await import(runtime.resolve('@deepseek-ai/cordis'));
  const { Storage } = await import(runtime.resolve('@deepseek-ai/dsh-storage'));
  const json = await import(runtime.resolve('@deepseek-ai/dsh-storage-json'));
  const domain = await import(runtime.resolve('@deepseek-ai/dsh-storage-domain'));
  const { LocalAuthService } = await import(join(source, 'host/auth-local.js'));
  const scratch = temp();
  cpSync(unitFile(dir, 'auth'), join(scratch, 'auth.json'));
  const ctx = new Context();
  try {
    await ctx.plugin(Storage);
    await ctx.plugin(json, { root: scratch });
    await ctx.plugin(domain, { backend: 'json' });
    await ctx.plugin(LocalAuthService, { sessionIdleSeconds: 3600, sessionAbsoluteSeconds: 86400 });
    const auth = ctx.get('auth');
    await auth.whenReady();
    const principals = await Promise.all(tokens.map(token => auth.resolveToken(token)));
    assert.ok(read(join(scratch, 'auth.json')).tables.roles.admin, 'legacy first read seeded the disposable copy');
    return principals;
  } finally { await ctx[Context.root].fiber.dispose(); }
}

const account = (password, disabled) => {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { username: randomUUID(), displayName: 'fixture', roles: ['member'], disabled,
    passwordHash: `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`,
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() };
};

// The private root is captured by the real launcher. Add a separately assigned
// group session and its rc.1 fork, legacy identities and binary sidecars offline.
async function fixture(t) {
  const dir = temp();
  const { session, header, events } = await capture(t, dir);
  const createdAt = new Date(header.createdAt).toISOString();
  const group = randomUUID(), project = randomUUID(), parent = randomUUID(), child = randomUUID();
  const projectHeader = { ...header, cwd: '/state/project', id: parent, agentPreset: 'standard' };
  const selected = [{ seq: 0, type: 'agent-preset/selected', time: header.createdAt, data: { agentPreset: 'chat' } },
    ...events.map(e => ({ ...e, seq: e.seq + 1 }))];
  function archive(h, body) {
    const path = join(dir, 'dsh/sessions/--state-project--', h.id);
    mkdirSync(path, { recursive: true });
    const text = [{ type: 'session', ...h }, ...body].map(e => JSON.stringify(e)).join('\n') + '\n';
    writeFileSync(join(path, 'session.v4.jsonl.zstd'), zstdCompressSync(text));
  }
  archive(projectHeader, selected);
  archive({ ...projectHeader, id: child, isSeeded: true, parentSession: parent, origin: 'side' }, buildForkSeed(selected, selected.length - 1));
  const users = { alice: account(randomBytes(32), false), bob: account(randomBytes(32), false), disabled: account(randomBytes(32), true) };
  const tokens = Object.keys(users).map(() => randomBytes(32).toString('hex'));
  const login_sessions = Object.fromEntries(Object.keys(users).map((userId, index) => [createHash('sha256').update(tokens[index]).digest('hex'),
    { userId, createdAt, lastSeenAt: createdAt, expiresAt: new Date(header.createdAt + 86400000).toISOString() }]));
  unit(dir, 'auth', 1, { seeded: true }, { users, roles: { member: { label: 'Member', builtIn: true, permissions: ['group.create', 'session.read.shared'] } },
    groups: { [group]: { name: 'fixture', ownerId: 'alice', memberIds: ['alice', 'bob'], createdAt, updatedAt: createdAt } }, login_sessions });
  const shared = { ownerId: 'alice', visibility: 'group-shared', groupId: group, createdAt };
  unit(dir, 'session_access', 3, null, { session_owners: {
    [session]: { ownerId: 'bob', visibility: 'personal-private', createdAt }, [parent]: shared, [child]: shared,
  }, workspace_access: { [project]: { kind: 'group', groupId: group, assignedAt: createdAt, assignedBy: 'alice' } } });
  unit(dir, 'workspace', 2, { initialized: true, workspaceIds: [project], archivedSessionIds: [parent], pinnedSessionIds: [session] }, {
    workspaces: { [project]: { path: '/state/project', title: 'fixture', sessionIds: [parent, child], createdAt, updatedAt: createdAt } },
  });
  mkdirSync(join(dir, 'project'));
  writeFileSync(join(dir, 'project/artifact.bin'), randomBytes(450));
  mkdirSync(join(dir, 'dsh/attachments'));
  writeFileSync(join(dir, 'dsh/attachments/example.bin'), randomBytes(120));
  writeFileSync(join(dir, 'dsh/preferences.json'), JSON.stringify({ theme: 'dark' }));
  return { dir, session, group, project, parent, child, archive, projectHeader, selected, tokens };
}

test('stopped rc.1 snapshot: dry run, interrupt, resume, repeat, restore and revoke all identities', async t => {
  const { dir, session, group, project, parent, child, tokens } = await fixture(t);
  const original = manifest(dir);
  const snapshot = sealSnapshot(dir, temp(), scope);
  const before = await authenticate(snapshot.dir, tokens);
  assert.deepEqual(before.map(user => user?.userId), ['alice', 'bob', undefined]);
  assert.deepEqual(before[1].permissions, ['group.create', 'session.read.shared']);
  const target = temp();
  const { metadata, expected } = dryRun(snapshot);
  const conversation = native => metadata.conversations.find(c => c.nativeSession === native);
  const local = key => metadata.local.find(user => user.nativeUser === key);
  assert.equal(conversation(session).soleWriter, local('bob').id);
  assert.equal(conversation(session).project, null);
  assert.equal(conversation(parent).owner, local('alice').id);
  assert.equal(conversation(parent).group, group);
  assert.equal(conversation(parent).nativeWorkspace, project);
  assert.equal(conversation(parent).project, metadata.projects[0].id);
  assert.equal(conversation(parent).lifecycle, 'archived');
  assert.equal(conversation(parent).preset, 'chat');
  assert.equal(conversation(child).parent, conversation(parent).id);
  assert.ok(conversation(child).locked && conversation(child).inheritedEventCount > 0);
  assert.ok(local('disabled').disabled);
  assert.equal(metadata.local.some(user => 'issuer' in user || 'subject' in user || 'passwordHash' in user), false);
  assert.equal(existsSync(join(target, 'active.json')), false);
  assert.throws(() => migrate(snapshot, target, { interrupt: true }), /interrupted/);
  assert.equal(existsSync(join(target, 'active.json')), false);
  const candidate = migrate(snapshot, target);
  const after = manifest(target);
  assert.equal(migrate(snapshot, target), candidate);
  assert.deepEqual(manifest(target), after);
  assert.deepEqual(read(join(target, 'mapping.json')), metadata);
  assert.throws(() => migrate({ ...snapshot, tenant: randomUUID() }, target), /mapping changed/);
  const clean = migrate(snapshot, temp());
  assert.deepEqual(manifest(candidate), manifest(clean));
  const restored = migrate(snapshot, target, { rollback: true });
  assert.equal(read(join(target, 'active.json')).generation, 'restored');
  assert.equal(read(join(target, 'active.json')).mapping, null);
  assert.equal(migrate(snapshot, target, { rollback: true }), restored);
  assert.throws(() => migrate(snapshot, target), /rollback already committed/);
  const auth = read(unitFile(dir, 'auth'));
  const old = Object.keys(auth.tables.login_sessions);
  assert.equal(old.length, 3);
  auth.tables.login_sessions = {};
  for (const path of [candidate, restored]) {
    assert.deepEqual(await authenticate(path, tokens), [undefined, undefined, undefined]);
    const saved = read(unitFile(path, 'auth'));
    for (const key of old) assert.equal(Object.hasOwn(saved.tables.login_sessions, key), false);
    assert.deepEqual(saved, auth);
    assert.deepEqual(manifest(path), expected);
    assert.deepEqual(manifest(path).filter(e => e.path !== 'dsh/storages/auth.json'), original.filter(e => e.path !== 'dsh/storages/auth.json'));
  }
  assert.deepEqual(manifest(dir), original);
  assert.deepEqual(manifest(snapshot.dir), original);
  t.diagnostic(`${original.length} entries; three histories; only auth.json changed in restored tree; three bearer grants removed`);
});

test('migration refuses missing, conflicting, tampered and linked evidence before activation', async t => {
  const { dir, session, parent, child, project, projectHeader, selected, archive } = await fixture(t);
  const snapshot = sealSnapshot(dir, temp(), scope);
  const target = temp();
  assert.throws(() => migrate(snapshot, target, { interrupt: true }), /interrupted/);
  writeFileSync(join(target, 'candidate/project/artifact.bin'), randomBytes(32));
  assert.throws(() => migrate(snapshot, target), /staged evidence changed/);
  assert.ok(!existsSync(join(target, 'active.json')));
  const corrupt = temp();
  migrate(snapshot, corrupt);
  const pointer = join(corrupt, 'active.json');
  writeFileSync(pointer, JSON.stringify({ ...read(pointer), mapping: null }));
  assert.throws(() => migrate(snapshot, corrupt), /wrong checkpoint/);
  assert.throws(() => migrate(snapshot, corrupt, { rollback: true }), /wrong checkpoint/);
  for (const [name, change] of [
    ['session_access', tables => delete tables.session_owners[session]],
    ['session_access', tables => { tables.session_owners[child].ownerId = 'bob'; }],
    ['session_access', tables => { tables.workspace_access[project].groupId = 'foreign'; }],
    ['workspace', tables => { tables.workspaces[project].sessionIds.push(session); }],
    ['auth', tables => { delete tables.users.alice; }],
    ['auth', tables => { tables.groups[Object.keys(tables.groups)[0]].memberIds = ['bob']; }],
    ['auth', tables => { tables.roles.admin = { label: 'Administrator', permissions: [], builtIn: true }; tables.users.alice.roles.push('admin'); }],
  ]) {
    const file = unitFile(dir, name), bytes = readFileSync(file), document = JSON.parse(bytes);
    change(document.tables);
    writeFileSync(file, JSON.stringify(document));
    assert.throws(() => dryRun(sealSnapshot(dir, temp(), scope)), /quarantine/);
    writeFileSync(file, bytes);
  }
  archive({ ...projectHeader, id: child, parentSession: parent, isSeeded: true }, buildForkSeed(selected.map((e, i) => i ? e : { ...e, time: e.time + 1 }), selected.length - 1));
  assert.throws(() => dryRun(sealSnapshot(dir, temp(), scope)), /fork/);
  writeFileSync(join(snapshot.dir, 'dsh/preferences.json'), '{}');
  assert.throws(() => dryRun(snapshot), /snapshot changed/);
  symlinkSync(dir, join(dir, 'foreign'));
  assert.throws(() => sealSnapshot(dir, temp(), scope), /unsafe entry/);
});

test('linked snapshot roots and ancestors are refused even inside the private tree', () => {
  const parent = temp(), link = join(temp(), 'alias');
  const child = join(parent, 'clean');
  mkdirSync(child);
  symlinkSync(parent, link);
  const scope = { tenant: 'fixture', runtime: 'local', store: 'one' };
  const snapshot = sealSnapshot(child, temp(), scope);
  for (const alias of [link, join(link, 'clean')]) {
    assert.throws(() => sealSnapshot(alias, temp(), scope), /unsafe directory/);
    assert.throws(() => sealSnapshot(child, alias, scope), /unsafe directory/);
    assert.throws(() => migrate(snapshot, alias), /unsafe directory/);
  }
});

test('selection reconstruction locks on the first recorded turn, never on the last header alone', () => {
  const start = { type: 'turn/start', seq: 1, data: { turn: 1 } };
  const terminal = { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } };
  const select = { type: 'agent-preset/selected', seq: 0, data: { agentPreset: 'chat' } };
  const header = { agentPreset: 'standard' };
  assert.deepEqual(reconstructLog(header, [select, start, terminal, { ...start, seq: 3, data: { turn: 2 } },
    { ...terminal, seq: 4, data: { ...terminal.data, turn: 2 } }]), { preset: 'chat', firstTurnSeq: 1, locked: true });
  for (const records of [[select, start], [select, start, terminal, select], [start, start], [terminal]]) {
    assert.throws(() => reconstructLog(header, records), /quarantine/);
  }
  assert.throws(() => reconstructLog({}, [start, terminal]), /missing turn evidence/);
});
