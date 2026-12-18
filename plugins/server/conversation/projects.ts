import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ApiError } from '../../../packages/contracts/chat.js'
import type { Access, Permission } from '../../../packages/contracts/identity.js'
import type { Caller } from './chat.js'
import type { z } from 'zod'
import type { projectChange, projectSummary, projectDetail, fileEntry } from '../../../packages/contracts/projects.js'

// Only the controller resolves native workspace identities. An empty
// workspace on a published row is a permanent retirement, not a new store.
export type Project = {
  id: string; tenant: string; owner: string; name: string; workspace: string
  version: number; archived: number
}

type ProjectChange = z.infer<typeof projectChange>
type ProjectSummary = z.infer<typeof projectSummary>
type ProjectDetail = z.infer<typeof projectDetail>
type VaultFile = z.infer<typeof fileEntry>
type RegistryAction = 'register' | 'rename' | 'unregister'

const namePattern = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}$/
// Flat plain-text allowlist: printable, CJK and whitespace; rejects controls
// (NUL/DEL/C1) so binary and archive payloads never validate.
const textPattern = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/u
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const columns = 'p.id,p.tenant,p.owner,p.name,p.workspace,p.version,p.archived'
const MAX_FILES = 8
const MAX_BYTES = 32_768
const MAX_FILE_BYTES = 8_192
const MAX_PROJECTS = 8
const MAX_LEASES = 4

const missing = () => new ApiError(404, 'not_found')
const denied = () => new ApiError(403, 'denied')
const conflict = () => new ApiError(409, 'conflict')
const invalid = () => new ApiError(400, 'invalid_request')
const tooLarge = () => new ApiError(413, 'too_large')


// Fixed .txt allowlist: no nested paths, links, controls, nontext or NUL.
function fileName(value: string): string {
  if (typeof value !== 'string' || !value.toLowerCase().endsWith('.txt') || !namePattern.test(value)) throw invalid()
  return value
}

export class Projects {
  readonly #db: DatabaseSync
  readonly #roster: (tenant: string) => readonly string[]
  readonly #manage: (op: RegistryAction, row: Project, check: () => void) => Promise<string>
  readonly #leases = new Map<string, string>()
  readonly #creating = new Set<string>()

  constructor(db: DatabaseSync, roster: (tenant: string) => readonly string[],
    manage: (op: RegistryAction, row: Project, check: () => void) => Promise<string>) {
    this.#db = db
    this.#roster = roster
    this.#manage = manage
    db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
      workspace TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS projects_member ON projects(tenant,owner);
    CREATE TABLE IF NOT EXISTS project_members (
      project TEXT NOT NULL REFERENCES projects(id), member TEXT NOT NULL, PRIMARY KEY(project,member)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS registry_changes (
      project TEXT PRIMARY KEY, owner TEXT NOT NULL, action TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS vault_files (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, project TEXT NOT NULL, owner TEXT NOT NULL,
      name TEXT NOT NULL, artifact INTEGER NOT NULL DEFAULT 0, bytes BLOB NOT NULL,
      UNIQUE(tenant,project,name COLLATE NOCASE)
    ) STRICT;`)
  }

  /**
   * Recheck the live caller, tenant, grants and exact membership on every
   * call. `action` is an additional required grant (e.g. project.manage,
   * file.read, file.write); `write` additionally demands a registered,
   * unarchived project, so archived and retired rows are rejected before
   * any mutation. Non-members, other tenants and quarantined rows are 404.
   */
  require(who: Caller, id: string, action?: Permission, write?: boolean): Project {
    const access = who.access()
    const { tenant, user } = access.principal
    this.#grant(access, 'project.list', 'project.read')
    if (action) this.#grant(access, action)
    const row = this.#row(tenant, user, id)
    if (!row) throw missing()
    if (write && !(row.workspace !== '' && row.archived === 0)) throw conflict()
    return row
  }

  /**
   * Synchronous exclusive writer lease for one project: 409 while another
   * holder is active, 429 at the capacity ceiling. Returns the synchronous
   * release. Membership removal deliberately never consults this lease, so
   * revocation stays live during a broker run.
   */
  lease(id: string): () => void {
    if (this.#leases.has(id)) throw conflict()
    if (this.#leases.size >= MAX_LEASES) throw new ApiError(429, 'busy')
    const token = randomUUID()
    this.#leases.set(id, token)
    return () => { if (this.#leases.get(id) === token) this.#leases.delete(id) }
  }

  /** Projects the caller is a member of, ordered by name then id. */
  list(who: Caller): ProjectSummary[] {
    const access = who.access()
    const { tenant, user } = access.principal
    this.#grant(access, 'project.list', 'project.read')
    return (this.#db.prepare(`SELECT ${columns} FROM projects p
      JOIN project_members m ON m.project=p.id
      WHERE p.tenant=? AND m.member=? AND NOT EXISTS
        (SELECT 1 FROM registry_changes WHERE project=p.id) ORDER BY p.name,p.id`)
      .all(tenant, user) as Project[]).map(row => this.#summary(access, row))
  }

  /** Detail including members; only a managing owner sees opaque user keys. */
  detail(who: Caller, id: string): ProjectDetail {
    const row = this.require(who, id)
    const access = who.access()
    const manage = this.#manages(access, row)
    const members = manage ? (this.#db.prepare('SELECT member FROM project_members WHERE project=? ORDER BY member')
      .all(row.id) as { member: string }[]).map(entry => entry.member) : []
    return { ...this.#summary(access, row), members }
  }

  // The intent must survive process loss, not just a caught exception.
  async create(who: Caller, name: string): Promise<ProjectSummary> {
    const access = who.access()
    const { tenant, user } = access.principal
    this.#grant(access, 'project.list', 'project.read', 'project.create')
    if (this.#creating.has(user)) throw conflict()
    // Registered plus uncertain registrations both count against the owner.
    const used = (this.#db.prepare(`SELECT (SELECT count(*) FROM projects WHERE owner=?) +
      (SELECT count(*) FROM registry_changes WHERE owner=? AND action='register') AS n`)
      .get(user, user) as { n: number }).n
    if (used >= MAX_PROJECTS) throw new ApiError(429, 'busy')
    const id = randomUUID()
    const row: Project = { id, tenant, owner: user, name, workspace: '', version: 1, archived: 0 }
    who.audit('project.register', 202, id)
    const release = this.lease(id)
    this.#creating.add(user)
    try {
      this.#quarantine(id, user, 'register')
      const workspace = await this.#manage('register', row, () => {
        const live = who.access()
        if (live.principal.tenant !== tenant || live.principal.user !== user) throw denied()
        this.#grant(live, 'project.list', 'project.read', 'project.create')
      })
      if (!workspace) throw new ApiError(503, 'runtime_unavailable')
      who.access()
      this.#publish(id, () => {
        this.#db.prepare('INSERT INTO projects(id,tenant,owner,name,workspace) VALUES (?,?,?,?,?)')
          .run(id, tenant, user, name, workspace)
        this.#db.prepare('INSERT INTO project_members VALUES (?,?)').run(id, user)
      })
      return this.#summary(access, { ...row, workspace })
    } finally { release(); this.#creating.delete(user) }
  }

  /**
   * Rename, archive, add/remove a member, unregister or delete. Every
   * command requires the managing owner and a live membership
   * recheck; `confirm` must equal the project id for unregister and delete.
   * Returns the fresh summary, or null for a successful delete.
   */
  async change(who: Caller, id: string, cmd: ProjectChange): Promise<ProjectSummary | null> {
    const target = this.#id(id)
    const access = who.access()
    const { tenant, user } = access.principal
    this.#grant(access, 'project.list', 'project.read')
    const managed = this.require(who, target, 'project.manage')
    if (managed.owner !== user) throw denied()
    this.#version(target, cmd.version)
    if (cmd.kind === 'delete') {
      if (cmd.confirm !== target) throw invalid()
      if (managed.workspace) throw conflict()
      const release = this.lease(target)
      try {
        who.audit('project.delete', 202, target)
        // Logical deletion removes all access. Keep the retired mapping,
        // quota, native records and vault bytes for stopped-copy recovery.
        this.#db.prepare('DELETE FROM project_members WHERE project=?').run(target)
      } finally { release() }
      return null
    }
    switch (cmd.kind) {
      case 'rename': {
        const name = cmd.name
        if (!managed.workspace) throw conflict()
        const release = this.lease(target)
        try {
          who.audit('project.rename', 202, target)
          this.#quarantine(target, user, 'rename')
          await this.#manage('rename', { ...managed, name }, () => {
            this.#grant(who.access(), 'project.list', 'project.read', 'project.manage')
            this.#version(target, cmd.version)
          })
          this.#publish(target, () => {
            const changed = this.#db.prepare('UPDATE projects SET name=?, version=version+1 WHERE id=? AND version=?')
              .run(name, target, cmd.version)
            if (!changed.changes) throw conflict()
          })
        } finally { release() }
        who.audit('project.rename', 200, target)
        break
      }
      case 'archive': {
        // Archiving an already archived or retired project is a no-op state
        // conflict; restoring a retired workspace is always refused.
        if (cmd.archived && !(managed.workspace !== '' && managed.archived === 0)) throw conflict()
        if (!cmd.archived && (managed.workspace === '' || managed.archived === 0)) throw conflict()
        const release = this.lease(target)
        try {
          who.audit('project.archive', 202, target)
          this.#publish(target, () => {
            const changed = this.#db.prepare('UPDATE projects SET archived=?, version=version+1 WHERE id=? AND version=?')
              .run(Number(cmd.archived), target, cmd.version)
            if (!changed.changes) throw conflict()
          })
        } finally { release() }
        who.audit('project.archive', 200, target)
        break
      }
      case 'member': {
        // Revocation is possible even during a run and after retirement.
        if (cmd.user === user || (cmd.add && !this.#roster(tenant).includes(cmd.user))) throw missing()
        if (cmd.add && (managed.archived || this.#leases.has(target))) throw conflict()
        who.audit(cmd.add ? 'project.member.add' : 'project.member.remove', 202, target)
        this.#db.exec('BEGIN IMMEDIATE')
        try {
          const changed = cmd.add
            ? this.#db.prepare('INSERT OR IGNORE INTO project_members VALUES (?,?)').run(target, cmd.user)
            : this.#db.prepare('DELETE FROM project_members WHERE project=? AND member=?').run(target, cmd.user)
          if (!changed.changes) throw conflict()
          this.#db.prepare('UPDATE projects SET version=version+1 WHERE id=?').run(target)
          this.#db.exec('COMMIT')
        } catch (error) {
          this.#db.exec('ROLLBACK')
          throw error
        }
        who.audit(cmd.add ? 'project.member.add' : 'project.member.remove', 200, target)
        break
      }
      case 'unregister': {
        this.#grant(access, 'project.manage')
        if (!managed.archived || !managed.workspace) throw conflict()
        if (cmd.confirm !== target) throw invalid()
        const release = this.lease(target)
        try {
          who.audit('project.unregister', 202, target)
          this.#quarantine(target, user, 'unregister')
          await this.#manage('unregister', managed, () => {
            const live = who.access()
            if (live.principal.tenant !== tenant || live.principal.user !== managed.owner) throw denied()
            this.#grant(live, 'project.list', 'project.read', 'project.manage')
            this.#version(target, cmd.version)
          })
          this.#publish(target, () => {
            // Retire the mapping permanently; history and files stay.
            const changed = this.#db.prepare(`UPDATE projects SET workspace='', archived=1, version=version+1
              WHERE id=? AND version=? AND archived=1`).run(target, cmd.version)
            if (!changed.changes) throw conflict()
          })
        } finally { release() }
        who.audit('project.unregister', 200, target)
        break
      }
    }
    const after = this.#row(tenant, user, target)
    if (!after) throw missing()
    return this.#summary(access, after)
  }

  /** Flat vault listing; `canDelete` marks the uploader or a managing owner. */
  files(who: Caller, id: string): VaultFile[] {
    const access = who.access()
    const { tenant, user } = access.principal
    const row = this.require(who, id, 'file.read')
    const manage = this.#manages(access, row)
    return (this.#db.prepare(`SELECT id,name,length(bytes) AS bytes,owner,artifact FROM vault_files
      WHERE tenant=? AND project=? ORDER BY rowid`).all(tenant, id) as
      { id: string; name: string; bytes: number; owner: string; artifact: number }[])
      .map(entry => ({ id: entry.id, name: entry.name, bytes: entry.bytes, artifact: entry.artifact === 1,
        canDelete: !row.archived && access.grants.has('file.write') && (entry.owner === user || manage) }))
  }

  /** Download one stored file; the same authorization applies per read. */
  download(who: Caller, id: string, file: string): { name: string; text: string } {
    const access = who.access()
    const { tenant } = access.principal
    this.require(who, id, 'file.read')
    const stored = this.#db.prepare('SELECT name,bytes FROM vault_files WHERE tenant=? AND project=? AND id=?')
      .get(tenant, id, this.#id(file)) as { name: string; bytes: Uint8Array } | undefined
    if (!stored) throw missing()
    return { name: stored.name, text: Buffer.from(stored.bytes.buffer, stored.bytes.byteOffset, stored.bytes.byteLength).toString('utf8') }
  }

  /** Store one file inside the project quota; bumps the project version. */
  put(who: Caller, id: string, version: number, name: string, content: string, artifact = false): void {
    const access = who.access()
    const { tenant, user } = access.principal
    this.require(who, id, 'file.write', true)
    this.#grant(access, 'file.read')
    if (this.#leases.has(id)) throw conflict()
    this.#version(id, version)
    const safeName = fileName(name)
    if (!content || !content.isWellFormed() || !textPattern.test(content) ||
        Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw invalid()
    const bytes = Buffer.from(content, 'utf8')
    const fileId = randomUUID()
    who.audit('project.file.put', 202, id)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#version(id, version)
      // Case-insensitive uniqueness: one flat namespace per project.
      if (this.#db.prepare('SELECT 1 FROM vault_files WHERE tenant=? AND project=? AND name=? COLLATE NOCASE')
          .get(tenant, id, safeName)) throw conflict()
      const used = (this.#db.prepare(`SELECT count(*) AS files, coalesce(sum(length(bytes)),0) AS total
        FROM vault_files WHERE tenant=? AND project=?`).get(tenant, id) as { files: number; total: number })
      if (used.files >= MAX_FILES || used.total + bytes.length > MAX_BYTES) throw tooLarge()
      this.#db.prepare('INSERT INTO vault_files (id,tenant,project,owner,name,artifact,bytes) VALUES (?,?,?,?,?,?,?)')
        .run(fileId, tenant, id, user, safeName, artifact === true ? 1 : 0, bytes)
      this.#db.prepare('UPDATE projects SET version=version+1 WHERE id=?').run(id)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    who.audit('project.file.put', 201, id)
  }

  /** Delete one file by its uploader or a managing owner; bumps the version. */
  remove(who: Caller, id: string, version: number, file: string): void {
    const access = who.access()
    const { tenant, user } = access.principal
    const row = this.require(who, id, 'file.write', true)
    this.#grant(access, 'file.read')
    if (this.#leases.has(id)) throw conflict()
    this.#version(id, version)
    const stored = this.#db.prepare('SELECT owner FROM vault_files WHERE tenant=? AND project=? AND id=?')
      .get(tenant, id, this.#id(file)) as { owner: string } | undefined
    if (!stored) throw missing()
    if (stored.owner !== user && !this.#manages(access, row)) throw denied()
    who.audit('project.file.remove', 202, id)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#version(id, version)
      const removed = this.#db.prepare('DELETE FROM vault_files WHERE tenant=? AND project=? AND id=?')
        .run(tenant, id, file)
      if (!removed.changes) throw missing()
      this.#db.prepare('UPDATE projects SET version=version+1 WHERE id=?').run(id)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    who.audit('project.file.remove', 200, id)
  }

  #grant(access: Access, ...actions: Permission[]): void {
    for (const action of actions) if (!access.grants.has(action)) throw denied()
  }

  #manages(access: Access, row: Project): boolean {
    return access.grants.has('project.manage') && row.owner === access.principal.user
  }

  #id(value: string): string {
    if (typeof value !== 'string' || !uuid.test(value)) throw missing()
    return value
  }

  // One membership-checked, non-quarantined row for this tenant and user.
  #row(tenant: string, user: string, id: string): Project | undefined {
    return this.#db.prepare(`SELECT ${columns} FROM projects p
      JOIN project_members m ON m.project=p.id
      WHERE p.id=? AND p.tenant=? AND m.member=? AND NOT EXISTS
        (SELECT 1 FROM registry_changes WHERE project=p.id)`)
      .get(this.#id(id), tenant, user) as Project | undefined
  }

  #summary(access: Access, row: Project): ProjectSummary {
    return { id: row.id, name: row.name, version: row.version, archived: row.archived === 1,
      retired: row.workspace === '', manage: this.#manages(access, row) }
  }

  #version(id: string, version: number): void {
    const row = this.#db.prepare('SELECT version FROM projects WHERE id=?').get(id) as { version: number } | undefined
    if (!row || row.version !== version) throw conflict()
  }

  #quarantine(id: string, owner: string, action: RegistryAction): void {
    this.#db.prepare('INSERT OR REPLACE INTO registry_changes VALUES (?,?,?)').run(id, owner, action)
  }

  // Commit a mutation and clear any quarantine intent atomically.
  #publish(id: string, apply: () => void): void {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      apply()
      this.#db.prepare('DELETE FROM registry_changes WHERE project=?').run(id)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }
}