// Offline rehearsal only. Every read is on a stopped synthetic copy; never
// initialize the legacy providers (even a read can provision or adopt data).
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { zstdDecompressSync } from 'node:zlib';

const root = process.env.M24_ROOT ? realpathSync(process.env.M24_ROOT) : process.env.M24_ROOT;
const runtime = createRequire(join(root, 'runtime/package.json'));
const { checkSessionLog } = await import(runtime.resolve('@deepseek-ai/dsh-session'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const authFile = 'dsh/storages/auth.json';
const encode = value => JSON.stringify(value) + '\n';
const requireEvidence = (ok, reason) => { if (!ok) throw new Error('quarantine: ' + reason); };
const row = (table, key) => {
  requireEvidence(typeof key === 'string' && key && Object.hasOwn(table, key), 'missing identity or grant');
  return table[key];
};

function directory(dir) {
  const path = resolve(dir);
  requireEvidence(path.startsWith(realpathSync(join(root, 'work')) + '/') && realpathSync(dir) === realpathSync(path) && lstatSync(dir).isDirectory(), 'unsafe directory');
  return path;
}

// Hash names, types, permissions and bytes. Never follow links into another
// tree or accept a second hard link to a protected file.
export function manifest(dir) {
  const entries = [];
  function walk(relative) {
    for (const name of readdirSync(join(dir, relative)).sort()) {
      const path = join(relative, name);
      const file = join(dir, path);
      const stat = lstatSync(file);
      requireEvidence(stat.isDirectory() || (stat.isFile() && stat.nlink === 1), 'unsafe entry');
      entries.push({ path, mode: stat.mode & 0o777, hash: stat.isDirectory() ? null : digest(readFileSync(file)) });
      if (stat.isDirectory()) walk(path);
    }
  }
  directory(dir);
  walk('');
  return entries;
}

function copy(source, target, entries, auth) {
  for (const { path, mode, hash } of entries) {
    const dest = join(target, path);
    if (hash === null) mkdirSync(dest);
    else if (path === authFile && auth) writeFileSync(dest, auth, { flag: 'wx' });
    else copyFileSync(join(source, path), dest);
    chmodSync(dest, mode);
  }
}

export function sealSnapshot(source, target, { tenant, runtime, store }) {
  const entries = manifest(source);
  requireEvidence([tenant, runtime, store].every(id => typeof id === 'string' && id.length > 0), 'missing scope');
  requireEvidence(!directory(target).startsWith(directory(source) + '/') && !readdirSync(target).length, 'unsafe snapshot target');
  copy(source, target, entries);
  requireEvidence(isDeepStrictEqual(entries, manifest(target)) && isDeepStrictEqual(entries, manifest(source)), 'inconsistent snapshot');
  return Object.freeze({ dir: target, tenant, runtime, store, sourceHash: digest(encode(entries)) });
}

function readUnit(dir, name, version, tables) {
  const unit = json(join(dir, 'dsh/storages', name + '.json'));
  requireEvidence(unit.unit.name === name && unit.unit.version === version, 'storage version');
  for (const table of tables) requireEvidence(unit.tables[table] && typeof unit.tables[table] === 'object' &&
    !Array.isArray(unit.tables[table]), 'missing table');
  return unit;
}

function readNativeLog(path) {
  const text = zstdDecompressSync(readFileSync(path), { maxOutputLength: 16 * 1024 * 1024 }).toString('utf8');
  requireEvidence(text.endsWith('\n'), 'torn history');
  const [{ type, ...header }, ...events] = text.slice(0, -1).split('\n').map(JSON.parse);
  requireEvidence(type === 'session' && header.version === 4 && header.id && header.origin !== 'subagent', 'unsupported history');
  const cut = events.findLastIndex(e => e.type === 'session/end-seed' && e.data.inherited === true);
  requireEvidence(header.isSeeded === (cut >= 0) && (!header.isSeeded || (cut > 0 && header.parentSession)), 'missing fork evidence');
  return checkSessionLog(header.id, header, events, header.isSeeded ? cut : 0, 'snapshot');
}

export function reconstructLog(header, events) {
  let preset = header.agentPreset, firstTurnSeq = null, open, last = 0;
  for (const { type, seq, data } of events) {
    if (type === 'agent-preset/selected') {
      requireEvidence(firstTurnSeq === null, 'selection after turn lock');
      preset = data.agentPreset;
    } else if (type === 'turn/start') {
      requireEvidence(!open && data.turn === last + 1 && ['chat', 'standard'].includes(preset), 'missing turn evidence');
      firstTurnSeq ??= seq;
      open = data.turn;
    } else if (type === 'turn/end') {
      requireEvidence(open && data.turn === open && data.reason?.kind, 'unmatched terminal');
      last = open;
      open = undefined;
    } else if (type === 'working-directory/change' || type === 'workspace-root/change') {
      throw new Error('quarantine: directory changed');
    }
  }
  requireEvidence(!open && ['chat', 'standard'].includes(preset), 'open turn or missing preset');
  return { preset, firstTurnSeq, locked: firstTurnSeq !== null };
}

// Quarantine the entire plan on ambiguous evidence. Do not create a partial
// grant graph. Local identities remain local; no issuer/subject is inferred.
export function dryRun(snapshot) {
  const { dir, tenant, runtime, store, sourceHash } = snapshot;
  const entries = manifest(dir);
  requireEvidence(digest(encode(entries)) === sourceHash, 'snapshot changed');
  const auth = readUnit(dir, 'auth', 1, ['users', 'roles', 'groups', 'login_sessions']);
  const { users, roles, groups } = auth.tables;
  const { session_owners: owners, workspace_access: grants } = readUnit(dir, 'session_access', 3, ['session_owners', 'workspace_access']).tables;
  const { global, tables: { workspaces } } = readUnit(dir, 'workspace', 2, ['workspaces']);
  requireEvidence(auth.global.seeded === true && global.initialized === true && !global.pendingMutation, 'incomplete domains');
  const id = (kind, native) => digest(encode([tenant, runtime, store, kind, native]));
  const local = Object.entries(users).map(([key, user]) => {
    requireEvidence(typeof user.disabled === 'boolean' && user.passwordHash && Array.isArray(user.roles), 'invalid user');
    for (const role of user.roles) requireEvidence(Array.isArray(row(roles, role).permissions), 'invalid role');
    return { id: id('local', key), nativeUser: key, roles: user.roles, disabled: user.disabled };
  });
  for (const group of Object.values(groups)) {
    row(users, group.ownerId);
    for (const member of group.memberIds) row(users, member);
  }
  const logs = new Map();
  for (const entry of entries) {
    if (!entry.path.startsWith('dsh/sessions/') || !entry.hash || entry.path.endsWith('/session.lock')) continue;
    requireEvidence(entry.path.endsWith('/session.v4.jsonl.zstd'), 'unsupported history file');
    const log = readNativeLog(join(dir, entry.path));
    requireEvidence(!logs.has(log.header.id), 'duplicate native ID');
    logs.set(log.header.id, log);
  }
  requireEvidence(logs.size && logs.size === Object.keys(owners).length, 'missing or orphaned ledger');
  const memberships = new Map();
  requireEvidence(isDeepStrictEqual([...global.workspaceIds].sort(), Object.keys(workspaces).sort()) &&
    isDeepStrictEqual(Object.keys(grants).sort(), Object.keys(workspaces).sort()), 'registry disagreement');
  const projects = global.workspaceIds.map(key => {
    const workspace = row(workspaces, key), grant = row(grants, key);
    if (grant.kind === 'group') { row(groups, grant.groupId); row(users, grant.assignedBy); }
    else { requireEvidence(grant.kind === 'personal', 'unknown workspace grant'); row(users, grant.ownerId); }
    for (const session of workspace.sessionIds) {
      requireEvidence(logs.has(session) && !memberships.has(session), 'conflicting workspace');
      memberships.set(session, key);
    }
    return { id: id('project', key), nativeWorkspace: key, grant };
  });
  const conversations = [];
  for (const [session, { header, events, inheritedEventCount }] of logs) {
    const owner = row(owners, session), user = row(users, owner.ownerId);
    const workspace = memberships.get(session);
    const grant = workspace && grants[workspace];
    const shared = owner.visibility === 'group-shared';
    if (shared) {
      requireEvidence(grant?.kind === 'group' && grant.groupId === owner.groupId &&
        row(groups, owner.groupId).memberIds.includes(owner.ownerId) && !user.roles.includes('admin'), 'conflicting group writer');
    } else {
      requireEvidence(owner.visibility === 'personal-private' && !owner.groupId &&
        (!grant || (grant.kind === 'personal' && grant.ownerId === owner.ownerId)), 'conflicting private owner');
    }
    requireEvidence(header.cwd === (workspace ? workspaces[workspace].path : '/state/work'), 'cwd disagreement');
    if (header.parentSession) {
      const parent = logs.get(header.parentSession);
      const source = row(owners, header.parentSession);
      requireEvidence(parent && parent.header.id !== session && header.isSeeded && source.ownerId === owner.ownerId &&
        memberships.get(header.parentSession) === workspace && isDeepStrictEqual(events.slice(0, inheritedEventCount),
          parent.events.slice(0, inheritedEventCount)), 'conflicting fork');
    } else requireEvidence(!header.origin, 'missing lineage');
    conversations.push({ id: id('conversation', session), nativeSession: session, owner: id('local', owner.ownerId),
      soleWriter: user.disabled ? null : id('local', owner.ownerId), group: shared ? owner.groupId : null,
      project: shared ? id('project', workspace) : null, nativeWorkspace: workspace ?? null,
      cwdPolicy: shared ? 'assigned-project' : 'managed-personal', cwd: header.cwd,
      parent: header.parentSession ? id('conversation', header.parentSession) : null, inheritedEventCount,
      ...reconstructLog(header, events), retention: 'persistent', lifecycle: global.archivedSessionIds.includes(session) ? 'archived' : 'active' });
  }
  for (const { header } of logs.values()) {
    const seen = new Set();
    for (let current = header; current; current = logs.get(current.parentSession)?.header) {
      requireEvidence(!seen.has(current.id), 'cyclic lineage');
      seen.add(current.id);
    }
  }
  // Preserve the local identity domain and password hashes byte-for-byte as
  // fields, never copy bearer grants into either bootable generation.
  auth.tables.login_sessions = {};
  const sanitized = encode(auth);
  const expected = entries.map(entry => entry.path === authFile ? { ...entry, hash: digest(sanitized) } : entry);
  return { expected, sanitized, metadata: { version: 1, tenant, runtime, store, sourceHash, local, projects, conversations } };
}

function atomic(path, value) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, encode(value), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temp, path);
}

// Separate generations: interruption after staging leaves no active pointer.
// Restart verifies every staged byte before switching. Rollback never deletes
// an existing tree or copies pre-migration sessions back into service.
export function migrate(snapshot, target, { interrupt = false, rollback = false } = {}) {
  const dir = directory(target), source = directory(snapshot.dir);
  requireEvidence(dir !== source && !dir.startsWith(source + '/') && !source.startsWith(dir + '/'), 'overlapping directories');
  const { expected, sanitized, metadata } = dryRun(snapshot);
  const generation = rollback ? 'restored' : 'candidate';
  const stage = join(dir, generation);
  const active = join(dir, 'active.json');
  const checkpoint = join(dir, 'mapping.json');
  const identity = digest(encode(metadata));
  manifest(dir);
  if (existsSync(checkpoint)) requireEvidence(isDeepStrictEqual(json(checkpoint), metadata), 'mapping changed');
  else {
    requireEvidence(!rollback && readdirSync(dir).length === 0, 'unexpected target');
    atomic(checkpoint, metadata);
  }
  const pointer = generation => ({ generation, identity, mapping: generation === 'restored' ? null : 'mapping.json' });
  const current = existsSync(active) ? json(active) : null;
  if (existsSync(active)) {
    requireEvidence(['candidate', 'restored'].includes(current?.generation) &&
      isDeepStrictEqual(current, pointer(current.generation)), 'wrong checkpoint');
  }
  if (rollback) requireEvidence(current, 'no active generation');
  else requireEvidence(current?.generation !== 'restored', 'rollback already committed');
  if (!existsSync(stage)) {
    requireEvidence(current?.generation !== generation, 'missing active generation');
    const temp = join(dir, randomUUID());
    mkdirSync(temp, { mode: 0o700 });
    copy(source, temp, expected, sanitized);
    requireEvidence(isDeepStrictEqual(manifest(temp), expected), 'copy mismatch');
    renameSync(temp, stage);
  }
  requireEvidence(isDeepStrictEqual(manifest(stage), expected), 'staged evidence changed');
  if (interrupt) throw new Error('interrupted before activation');
  if (current?.generation !== generation) atomic(active, pointer(generation));
  return stage;
}
