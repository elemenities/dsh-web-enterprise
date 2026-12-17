// M36.B — explicit offline migration of the legacy local-account model.
//
// Stopped copies only. Every read lands on a private directory the operator
// already froze; nothing here boots a legacy provider, opens a writable auth
// domain, links identities by email/name/directory, or touches production
// data. Shipped verbatim as lib/offline.mjs inside the installed package:
//
//   import { plan, migrate } from './offline.mjs'
//
// plan() is a pure dry run over one private tree and produces no target.
// migrate() stages one isolated generation behind a pointer, verifies every
// staged byte, and is idempotent, interruptible and reversible. Operator
// supplied revocations are reconciled into every generation, rollback
// included, so a stopped rollback never reopens a revoked session.
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'

export const MANIFEST_VERSION = 1
const POLICY_REVISION = 1
const UNITS = { auth: 1, session_access: 3, workspace: 2 }
const STORAGE = 'dsh/storages'
const SESSIONS = 'dsh/sessions'
const AUTH_FILE = `${STORAGE}/auth.json`
const LOG_SUFFIX = '/session.v4.jsonl.zstd'
const LOG_LIMIT = 16 * 1024 * 1024
const SCRYPT = /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/
const IDENTIFIER = /^[\p{L}\p{N}][\p{L}\p{N} ._'@+:=/-]{0,126}$/u
const CANDIDATE = 'candidate'
const RESTORED = 'restored'
// Recorded as denied regardless of any imported grant. Re-enabling any of
// these requires its own milestone and gate evidence.
const UNMIGRATED = { agent: true, project: true, temporaryChat: true, file: true, terminal: true,
  automation: true, codeReview: true, plugin: true, administration: true, contentAudit: true }
// Base grants: exactly the personal Chat actions the legacy local model
// exercised. Everything else — projects, agents, temporary Chat, files,
// terminal, automation, administration — stays denied until separately
// authorized, regardless of the imported grants.
const PERSONAL_GRANTS = ['chat.personal.create', 'chat.personal.read', 'chat.personal.send',
  'chat.personal.update', 'chat.personal.delete', 'chat.search']
const CHAT_GROUP = 'legacy-chat-users'

const encode = value => JSON.stringify(value) + '\n'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const sha256 = value => digest(JSON.stringify(value))
const groupOf = id => digest(encode(['group', id]))

export class Quarantine extends Error {
  constructor(reason) { super(`migration quarantined: ${reason}`); this.name = 'Quarantine' }
}
const evidence = (ok, reason) => { if (!ok) throw new Quarantine(reason) }
const record = (table, key) => {
  evidence(typeof key === 'string' && key !== '' && Object.hasOwn(table ?? {}, key), 'unknown reference')
  return table[key]
}

function absolute(path, what) {
  evidence(typeof path === 'string' && path.startsWith('/') && !path.split('/').includes('..'), `unsafe ${what}`)
  return resolve(path)
}

// A private directory is trusted only when every component resolves to itself
// (no /tmp symlink jump, no link inside the tree) and it neither contains nor
// is contained by the other party.
function privateDirectory(path, what, against) {
  const target = absolute(path, what)
  const stat = lstatSync(target)
  evidence(target !== '/' && realpathSync(target) === target && stat.isDirectory() &&
    stat.uid === process.getuid() && !(stat.mode & 0o077), `unsafe ${what}`)
  if (against !== undefined) {
    evidence(target !== against && !target.startsWith(against + '/') && !against.startsWith(target + '/'),
      `overlapping ${what}`)
  }
  return target
}

function writePrivate(file, value) {
  const temp = `${file}.${randomUUID()}`
  writeFileSync(temp, encode(value), { flag: 'wx', mode: 0o600, flush: true })
  renameSync(temp, file)
}

// --- integrity -------------------------------------------------------------

// Hash names, types, modes and bytes. Never follow a link into another tree
// and never accept a second hard link to a private file.
export function manifest(dir) {
  const root = privateDirectory(dir, 'directory')
  const entries = []
  const walk = relative => {
    for (const name of readdirSync(join(root, relative)).sort()) {
      const path = relative === '' ? name : `${relative}/${name}`
      const stat = lstatSync(join(root, path))
      evidence(stat.isDirectory() || (stat.isFile() && stat.nlink === 1), 'unsafe entry')
      entries.push({ path, mode: stat.mode & 0o777, hash: stat.isDirectory() ? null : digest(readFileSync(join(root, path))) })
      if (stat.isDirectory()) walk(path)
    }
  }
  walk('')
  return entries
}

const fingerprint = entries => sha256(entries.map(entry => [entry.path, entry.mode.toString(8), entry.hash]))

function copy(source, target, entries, rewrite) {
  for (const { path, mode, hash } of entries) {
    const dest = join(target, path)
    if (hash === null) { mkdirSync(dest, { mode }); chmodSync(dest, mode); continue }
    const bytes = rewrite?.(path)
    evidence(bytes === undefined || Buffer.isBuffer(bytes), 'rejected rewrite')
    if (bytes === undefined) copyFileSync(join(source, path), dest)
    else writeFileSync(dest, bytes, { flag: 'wx', mode: 0o600 })
    chmodSync(dest, mode)
  }
}

function readUnit(dir, name, tables) {
  const unit = json(join(dir, STORAGE, `${name}.json`))
  evidence(unit?.unit?.name === name && unit.unit.version === UNITS[name], 'storage version')
  for (const table of tables) {
    evidence(unit.tables?.[table] && typeof unit.tables[table] === 'object' && !Array.isArray(unit.tables[table]),
      'missing table')
  }
  return unit
}

function readNativeLog(path) {
  const text = zstdDecompressSync(readFileSync(path), { maxOutputLength: LOG_LIMIT }).toString('utf8')
  evidence(text.endsWith('\n'), 'torn history')
  const [{ type, ...header }, ...events] = text.slice(0, -1).split('\n').map(JSON.parse)
  evidence(type === 'session' && header.version === 4 && typeof header.id === 'string' && header.id !== '' &&
    header.origin !== 'subagent', 'unsupported history')
  const cut = events.findLastIndex(event => event.type === 'session/end-seed' && event.data?.inherited === true)
  evidence(header.isSeeded === (cut >= 0) && (!header.isSeeded || (cut > 0 && header.parentSession)),
    'missing fork evidence')
  return checkSessionLog(header.id, header, events, header.isSeeded ? cut : 0, 'snapshot')
}

// Reconstruct the mode lock from recorded turn evidence, never from the last
// header alone: a stale header cannot unlock a session.
function reconstructLog(header, events) {
  let preset = header.agentPreset, firstTurnSeq = null, open, last = 0
  for (const { type, seq, data } of events) {
    if (type === 'agent-preset/selected') {
      evidence(firstTurnSeq === null, 'selection after turn lock')
      preset = data.agentPreset
    } else if (type === 'turn/start') {
      evidence(!open && data.turn === last + 1 && ['chat', 'standard'].includes(preset), 'missing turn evidence')
      firstTurnSeq ??= seq
      open = data.turn
    } else if (type === 'turn/end') {
      evidence(open && data.turn === open && data.reason?.kind, 'unmatched terminal')
      last = open
      open = undefined
    } else if (type === 'working-directory/change' || type === 'workspace-root/change') {
      throw new Quarantine('directory changed')
    }
  }
  evidence(!open && ['chat', 'standard'].includes(preset), 'open turn or missing preset')
  return { preset, firstTurnSeq, locked: firstTurnSeq !== null }
}

// --- reading ---------------------------------------------------------------

const idList = (value, what) => {
  evidence(Array.isArray(value) && new Set(value).size === value.length &&
    value.every(id => typeof id === 'string' && id !== ''), what)
  return [...value]
}

// Revocations apply to both the new policy and the stopped legacy rollback.
function sanitizeAuth(legacy, revoked) {
  const users = { ...legacy.users }
  for (const id of revoked) users[id] = { ...users[id], disabled: true }
  return { ...legacy.auth, tables: { ...legacy.auth.tables, users, login_sessions: {} } }
}

function readLegacy(dir) {
  const entries = manifest(dir)
  evidence(!entries.some(e => ['policy.json', 'access.json'].includes(e.path)), 'unexpected policy artifacts')
  const auth = readUnit(dir, 'auth', ['users', 'roles', 'groups', 'login_sessions'])
  const access = readUnit(dir, 'session_access', ['session_owners', 'workspace_access'])
  const workspace = readUnit(dir, 'workspace', ['workspaces'])
  evidence(auth.global?.seeded === true, 'incomplete identity domain')
  evidence(workspace.global?.initialized === true && !workspace.global.pendingMutation, 'incomplete workspace domain')
  const logs = new Map()
  for (const entry of entries) {
    if (!entry.path.startsWith(`${SESSIONS}/`) || !entry.hash || entry.path.endsWith('/session.lock')) continue
    evidence(entry.path.endsWith(LOG_SUFFIX), 'unsupported history file')
    const log = readNativeLog(join(dir, entry.path))
    evidence(entry.path.split('/').at(-2) === log.header.id && !logs.has(log.header.id), 'conflicting native session')
    logs.set(log.header.id, log)
  }
  const { workspaces } = workspace.tables
  evidence(isDeepStrictEqual(idList(workspace.global.workspaceIds, 'workspace registry').sort(),
    Object.keys(workspaces).sort()) && isDeepStrictEqual(Object.keys(access.tables.workspace_access).sort(),
      Object.keys(workspaces).sort()), 'registry disagreement')
  const lifecycle = { archived: idList(workspace.global.archivedSessionIds ?? [], 'archived session list'),
    pinned: idList(workspace.global.pinnedSessionIds ?? [], 'pinned session list') }
  return { entries, auth, logs, workspaces, lifecycle,
    users: auth.tables.users, roles: auth.tables.roles, groups: auth.tables.groups,
    owners: access.tables.session_owners, grants: access.tables.workspace_access }
}

// --- graph validation ------------------------------------------------------

// Quarantine the entire graph on ambiguous evidence. No partial grant graph
// is ever produced; a conflicted mapping is refused, not guessed.
function readGraph(legacy, subjectOf) {
  const { users, roles, groups, owners, grants, workspaces, logs, lifecycle } = legacy
  const usernames = new Set()
  const accounts = Object.keys(users).sort().map(userId => {
    const user = record(users, userId)
    evidence(user && typeof user.username === 'string' && user.username !== '' && typeof user.displayName === 'string' &&
      IDENTIFIER.test(user.username) && SCRYPT.test(user.passwordHash ?? '') && typeof user.disabled === 'boolean' &&
      Array.isArray(user.roles) && user.roles.length > 0, 'invalid account')
    evidence(user.username.trim() === user.username && !usernames.has(user.username) &&
      user.displayName.trim() && user.displayName.length <= 128, 'ambiguous account')
    usernames.add(user.username)
    for (const role of user.roles) {
      const found = record(roles, role)
      evidence(Array.isArray(found.permissions) && found.permissions.every(p => typeof p === 'string' && p), 'invalid role')
    }
    return { userId, username: user.username, name: user.displayName, hash: user.passwordHash,
      disabled: user.disabled, roles: [...user.roles], subject: subjectOf(userId),
      permissions: [...new Set(user.roles.flatMap(role => record(roles, role).permissions))].sort() }
  })
  const groupIds = Object.keys(groups).sort()
  const memberships = new Map()
  for (const groupId of groupIds) {
    const group = record(groups, groupId)
    evidence(group && typeof group.name === 'string' && typeof group.ownerId === 'string', 'invalid group')
    record(users, group.ownerId)
    evidence(Array.isArray(group.memberIds) && new Set(group.memberIds).size === group.memberIds.length &&
      group.memberIds.includes(group.ownerId), 'invalid group')
    for (const member of group.memberIds) record(users, member)
    memberships.set(groupId, [...group.memberIds])
  }

  // The native session set and the ownership ledger must agree exactly.
  evidence(logs.size > 0 && logs.size === Object.keys(owners).length, 'missing or orphaned ownership ledger')
  const assigned = new Map()
  const projects = []
  for (const workspaceId of Object.keys(workspaces).sort()) {
    const workspace = record(workspaces, workspaceId)
    const grant = record(grants, workspaceId)
    evidence(typeof workspace.path === 'string' && workspace.path.startsWith('/'), 'invalid workspace path')
    if (grant.kind === 'group') { record(groups, grant.groupId); record(users, grant.assignedBy) }
    else { evidence(grant.kind === 'personal', 'unknown workspace grant'); record(users, grant.ownerId) }
    for (const session of workspace.sessionIds ?? []) {
      evidence(logs.has(session) && !assigned.has(session), 'conflicting workspace membership')
      assigned.set(session, workspaceId)
    }
    projects.push({ workspaceId, path: workspace.path, grant, sessions: [...(workspace.sessionIds ?? [])] })
  }

  const conversations = []
  for (const [session, { header, events, inheritedEventCount }] of logs) {
    const owner = record(owners, session)
    const user = record(users, owner.ownerId)
    const workspaceId = assigned.get(session) ?? null
    const grant = workspaceId === null ? undefined : grants[workspaceId]
    const shared = owner.visibility === 'group-shared'
    if (shared) {
      evidence(typeof owner.groupId === 'string' && owner.groupId !== '' && grant?.kind === 'group' &&
        grant.groupId === owner.groupId, 'session and workspace scope disagree')
      evidence(memberships.get(owner.groupId).includes(owner.ownerId), 'creator left the sharing group')
      // The legacy admin audit path cannot confer group writing.
      evidence(!user.roles.includes('admin'), 'conflicting group writer')
    } else {
      evidence(owner.visibility === 'personal-private' && !owner.groupId, 'conflicting sharing record')
      evidence(!grant || (grant.kind === 'personal' && grant.ownerId === owner.ownerId), 'conflicting private owner')
    }
    evidence(header.cwd === (workspaceId === null ? '/state/work' : workspaces[workspaceId].path), 'cwd disagreement')
    if (header.parentSession) {
      const parent = logs.get(header.parentSession)
      evidence(parent && parent.header.id !== session && header.isSeeded &&
        record(owners, header.parentSession).ownerId === owner.ownerId &&
        (assigned.get(header.parentSession) ?? null) === workspaceId &&
        isDeepStrictEqual(events.slice(0, inheritedEventCount), parent.events.slice(0, inheritedEventCount)),
        'conflicting fork')
    } else evidence(!header.origin, 'missing lineage')
    conversations.push({ session, header, events, inheritedEventCount, owner: owner.ownerId, shared,
      group: shared ? owner.groupId : null, workspaceId, ...reconstructLog(header, events) })
  }
  for (const { header } of logs.values()) {
    const seen = new Set()
    for (let current = header; current; current = logs.get(current.parentSession)?.header) {
      evidence(!seen.has(current.id), 'cyclic lineage')
      seen.add(current.id)
    }
  }
  for (const id of [...lifecycle.archived, ...lifecycle.pinned]) evidence(logs.has(id), 'unknown lifecycle session')
  return { accounts, groupIds, memberships, conversations, projects }
}

// --- policy and ACL --------------------------------------------------------

// One tenant, local only, Policy revision 1. Legacy group membership is carried
// over exactly; every role grants only the base personal Chat actions. Legacy
// role permissions with no exact successor (admin.access, users.manage,
// roles.manage, group.manage.any and the read-all audit read) are dropped, and
// no imported permission makes an account an administrator.
function buildPolicy(graph, scope, revoked) {
  const denied = new Set(revoked)
  const roles = [{ group: CHAT_GROUP, allow: [...PERSONAL_GRANTS], deny: [] },
    ...graph.groupIds.map(groupId => ({ group: groupOf(groupId), allow: [...PERSONAL_GRANTS], deny: [] }))]
  const tenant = {
    id: scope.tenant,
    enabled: [...PERSONAL_GRANTS],
    roles,
    accounts: graph.accounts.map(account => {
      const inactive = account.disabled || denied.has(account.userId)
      return {
        issuer: 'local', subject: account.subject, username: account.username, name: account.name,
        // A disabled or revoked principal keeps no group at all, so no role in
        // any tenant can match it and the resolver refuses it independently.
        groups: inactive ? [] : [CHAT_GROUP, ...graph.groupIds.filter(groupId =>
          graph.memberships.get(groupId).includes(account.userId)).map(groupOf)],
        disabled: inactive,
        // Never automatic: administrative duty requires separate approval.
        adminApproved: false,
        passwordHash: account.hash,
      }
    }),
  }
  evidence(roles.length <= 128 && tenant.accounts.length <= 4096 && tenant.accounts.every(a => a.groups.length <= 64),
    'policy capacity')
  const policy = { version: 1, revision: POLICY_REVISION, local: true, lifetimeSeconds: 900, tenants: [tenant] }
  evidence(Buffer.byteLength(encode(policy)) <= 1024 * 1024, 'policy capacity')
  return policy
}

// Per-resource ACL only. Group sharing and writing are never a global
// permission; a sole non-admin creator who is still a member keeps the write.
function buildAccess(graph, revoked) {
  const denied = new Set(revoked)
  for (const account of graph.accounts) if (account.disabled) denied.add(account.userId)
  const subjects = new Map(graph.accounts.map(a => [a.userId, a.subject]))
  return [...graph.conversations].sort((a, b) => (a.session < b.session ? -1 : 1)).map(conversation => {
    const reader = []
    const writer = []
    if (conversation.shared) {
      // Readers are the group's current members only. Administrators are never
      // inferred readers here, unlike the legacy audit read path.
      for (const member of graph.memberships.get(conversation.group)) if (!denied.has(member)) reader.push(member)
      // The sole writer stays the creator while still a member, never an admin.
      const owner = graph.memberships.get(conversation.group).includes(conversation.owner)
      if (owner && !denied.has(conversation.owner)) writer.push(conversation.owner)
    } else if (!denied.has(conversation.owner)) {
      reader.push(conversation.owner)
      writer.push(conversation.owner)
    }
    return { session: conversation.session, reader: reader.map(id => subjects.get(id)).sort(),
      writer: writer.map(id => subjects.get(id)).sort() }
  })
}

// Before/after comparison input for one synthetic user. Disabled and revoked
// principals lose every read and write; nothing else is inferred.
function effectiveAccess(graph, access, revoked) {
  const denied = new Set(revoked)
  return graph.accounts.map(account => {
    const active = !account.disabled && !denied.has(account.userId)
    const read = [], write = []
    if (active) for (const row of access) {
      if (row.reader.includes(account.subject)) read.push(row.session)
      if (row.writer.includes(account.subject)) write.push(row.session)
    }
    return { subject: account.subject, active, read: read.sort(), write: write.sort() }
  })
}

// --- public: plan ----------------------------------------------------------

function readScope(value) {
  evidence(value && typeof value === 'object' && !Array.isArray(value), 'missing scope')
  evidence(Object.keys(value).length === 3, 'invalid scope')
  const scope = {}
  for (const key of ['tenant', 'runtime', 'store']) {
    const id = value[key]
    evidence(typeof id === 'string' && id !== '' && id.length <= 255 && !/[\s\p{Cc}]/u.test(id), `invalid scope.${key}`)
    scope[key] = id
  }
  return scope
}

function readRevoked(value) {
  evidence(Array.isArray(value) && new Set(value).size === value.length &&
    value.every(id => typeof id === 'string' && id !== ''), 'invalid revoked list')
  return [...value].sort()
}

function readOptions(options) {
  evidence(options && typeof options === 'object' && !Array.isArray(options), 'missing options')
  for (const key of Object.keys(options)) evidence(['digest', 'revoked', 'interrupt', 'rollback'].includes(key), 'unknown option')
  evidence(typeof options.digest === 'string' && /^[0-9a-f]{64}$/.test(options.digest), 'missing digest')
  evidence(options.interrupt === undefined || typeof options.interrupt === 'boolean', 'invalid interrupt')
  evidence(options.rollback === undefined || typeof options.rollback === 'boolean', 'invalid rollback')
  return { digest: options.digest, revoked: readRevoked(options.revoked),
    interrupt: options.interrupt === true, rollback: options.rollback === true }
}

// Shared preparation. Every failure is one sanitized Quarantine raised before
// any target is written; the caller never sees a partially built grant graph.
// The digest binds the source manifest and the scope only, so a reconcile run
// and a plain run of the same stopped tree share one identity. Post-snapshot
// revocations are reconciled inside that identity and recorded, never guessed.
function prepare(source, scope) {
  const dir = privateDirectory(absolute(source, 'source'), 'source')
  const domain = readScope(scope)
  const legacy = readLegacy(dir)
  const subjectOf = id => sha256([domain.tenant, domain.runtime, domain.store, 'local', id])
  const graph = readGraph(legacy, subjectOf)
  const metadata = {
    version: MANIFEST_VERSION, scope: domain, sourceHash: fingerprint(legacy.entries),
    subjects: graph.accounts.map(account => account.subject).sort(),
    conversations: graph.conversations.map(conversation => ({ native: conversation.session,
      owner: subjectOf(conversation.owner), parent: conversation.header.parentSession ?? null,
      inheritedEventCount: conversation.inheritedEventCount, preset: conversation.preset,
      locked: conversation.locked, lifecycle: legacy.lifecycle.archived.includes(conversation.session) ? 'archived' : 'active' })),
    projects: graph.projects.map(project => ({ native: project.workspaceId, sessions: [...project.sessions].sort() })),
    unmigrated: UNMIGRATED,
    // Every legacy permission that had no exact successor, kept for review.
    dropped: [...new Set(graph.accounts.flatMap(account => account.permissions))].sort(),
  }
  return { dir, legacy, graph, metadata, hash: digest(encode(metadata)) }
}

// Apply an explicit reconcile list to one prepared plan. Unknown ids are
// refused rather than ignored, so a forged list cannot narrow a real grant by
// quietly dropping an entry.
function reconcileDocument(prepared, revoked) {
  const { graph, metadata, hash } = prepared
  const known = new Set(graph.accounts.map(account => account.userId))
  for (const userId of revoked) evidence(known.has(userId), 'revoked unknown account')
  const access = buildAccess(graph, revoked)
  return { digest: hash, metadata, access,
    policy: buildPolicy(graph, metadata.scope, revoked),
    effective: effectiveAccess(graph, access, revoked),
    unmigrated: UNMIGRATED, revoked: [...revoked].sort() }
}

// Do not propagate parser diagnostics containing native log or credential data.
function guarded(operation) {
  try { return operation() }
  catch (error) {
    if (error instanceof Quarantine) throw error
    throw new Quarantine('invalid or unavailable snapshot')
  }
}

export function plan(source, scope) {
  return guarded(() => reconcileDocument(prepare(source, scope), []))
}

// Compare the complete tree, not just the source files. The pointer is the
// only activation record; there are no mutable, separately published ACLs.
function generationFor(prepared, dir, name, revoked, create) {
  const { legacy } = prepared
  const document = reconcileDocument(prepared, revoked)
  const stage = join(dir, name)
  const auth = Buffer.from(encode(sanitizeAuth(legacy, revoked)))
  const expected = legacy.entries.map(e => e.path === AUTH_FILE ? { ...e, hash: digest(auth) } : e)
  for (const field of ['policy', 'access']) {
    expected.push({ path: `${field}.json`, hash: digest(encode(document[field])), mode: 0o600 })
  }
  const verify = path => {
    const actual = manifest(path)
    const byPath = new Map(actual.map(entry => [entry.path, entry]))
    evidence(actual.length === expected.length && expected.every(e => isDeepStrictEqual(byPath.get(e.path), e)),
      'staged evidence changed')
  }
  if (!existsSync(stage)) {
    evidence(create, 'missing generation')
    const temp = join(dir, randomUUID())
    mkdirSync(temp, { mode: 0o700 })
    copy(prepared.dir, temp, legacy.entries, path => path === AUTH_FILE ? auth : undefined)
    writePrivate(join(temp, 'policy.json'), document.policy)
    writePrivate(join(temp, 'access.json'), document.access)
    verify(temp)
    renameSync(temp, stage)
  } else verify(stage)
  return stage
}

export function migrate(source, target, scope, options) {
  return guarded(() => {
    const { digest: expected, revoked, interrupt, rollback } = readOptions(options)
    const prepared = prepare(source, scope)
    evidence(prepared.hash === expected, 'stale digest')
    const dir = privateDirectory(target, 'target', prepared.dir)
    const active = join(dir, 'active.json')
    const checkpoint = join(dir, 'mapping.json')
    manifest(dir)
    if (existsSync(checkpoint)) {
      evidence(isDeepStrictEqual(json(checkpoint), prepared.metadata), 'mapping changed')
    } else {
      evidence(!rollback && readdirSync(dir).length === 0, 'unexpected target')
      reconcileDocument(prepared, revoked)
      writePrivate(checkpoint, prepared.metadata)
    }
    const generation = rollback ? RESTORED : CANDIDATE
    const pointer = { generation, digest: expected, revoked }
    const current = existsSync(active) ? json(active) : null
    if (current) {
      evidence([CANDIDATE, RESTORED].includes(current.generation) && current.digest === expected &&
        readRevoked(current.revoked).every(id => revoked.includes(id)), 'conflicting activation or lost revocation')
      if (current.generation === generation) evidence(isDeepStrictEqual(current, pointer), 'activation changed')
      else {
        evidence(rollback, 'rollback already committed')
        generationFor(prepared, dir, current.generation, current.revoked, false)
      }
    } else evidence(!rollback && !existsSync(active), 'missing activation')
    const tree = generationFor(prepared, dir, generation, revoked, current?.generation !== generation)
    evidence(fingerprint(manifest(prepared.dir)) === prepared.metadata.sourceHash, 'source changed')
    if (interrupt) throw new Quarantine('interrupted before activation')
    if (current?.generation !== generation) writePrivate(active, pointer)
    return { tree, active, generation, digest: expected, revoked, policy: join(tree, 'policy.json'), access: join(tree, 'access.json') }
  })
}
