import { randomUUID } from 'node:crypto';
import { openBroker } from '../m24/broker.mjs';
import { authorizeProject, projectRights, requireThat } from '../m25/contract.mjs';
import { Vault } from './vault.mjs';

// The private supervisor owns the only active control plane. All sessions in
// one project share one DSH store; registry and session writes never overlap.
export class Projects {
  #busy = new Set();
  constructor(db, supervisor, operations) {
    this.operations = operations;
    this.db = db;
    this.supervisor = supervisor;
    db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
      store TEXT NOT NULL UNIQUE, workspace TEXT UNIQUE, archived INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS project_members (
      project TEXT NOT NULL REFERENCES projects(id), member TEXT NOT NULL, PRIMARY KEY(project,member)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS registry_changes (
      project TEXT PRIMARY KEY, store TEXT NOT NULL, owner TEXT NOT NULL, action TEXT NOT NULL
    ) STRICT;`);
    this.files = new Vault(db, (p, id, action) => this.get(p, id, action));
  }
  fence(id) {
    requireThat(!this.#busy.has(id), 409, 'project_busy');
    requireThat(this.#busy.size < 4, 429, 'capacity');
    this.#busy.add(id);
    return () => this.#busy.delete(id);
  }
  get(p, id, action = 'read') {
    const row = this.db.prepare(`SELECT p.*,m.member FROM projects p JOIN project_members m ON m.project=p.id
      WHERE p.id=? AND p.tenant=? AND m.member=? AND NOT EXISTS
      (SELECT 1 FROM registry_changes WHERE project=p.id)`).get(id, p.tenant, p.user);
    authorizeProject(p, action, row);
    return row;
  }
  list(p) {
    authorizeProject(p, 'list');
    return this.db.prepare(`SELECT p.* FROM projects p JOIN project_members m ON m.project=p.id
      WHERE m.member=? AND p.tenant=? AND NOT EXISTS
      (SELECT 1 FROM registry_changes WHERE project=p.id) ORDER BY p.name,p.id`).all(p.user, p.tenant).map(row => ({
        id: row.id, name: row.name, archived: !!row.archived, registered: !!row.workspace, ...projectRights(p, row),
      }));
  }
  members(p, id) {
    this.get(p, id, 'manage');
    return this.db.prepare(`SELECT member FROM project_members WHERE project=? AND member<>?`).all(id, p.user);
  }
  membership(p, id, { member, active }) {
    this.get(p, id, 'manage');
    requireThat(member !== p.user && this.db.prepare('SELECT 1 FROM principals WHERE tenant=? AND user=?').get(p.tenant, member), 404, 'not_found');
    // Revocation is never blocked behind a worker. The next authorization
    // check observes the new revision even on remove/re-add between ticks.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const change = this.db.prepare(active ? 'INSERT OR IGNORE INTO project_members VALUES (?,?)' :
        'DELETE FROM project_members WHERE project=? AND member=?').run(id, member);
      if (change.changes) this.db.prepare('UPDATE projects SET revision=revision+1 WHERE id=?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async #manage(who, row, method, params) {
    const p = who();
    const session = randomUUID();
    const box = this.supervisor.find(p, { ...row, project: row.id });
    const worker = await box.launch({ session, workspace: row.workspace ?? 'new', manage: true });
    try {
      if (method === 'register') authorizeProject(who(), 'create');
      else this.get(who(), row.id, 'manage');
      const broker = openBroker(worker, { tenant: p.tenant, user: p.user, store: row.store, session, conversation: row.id });
      // No atomic transaction spans native storage and SQLite. Record intent
      // before dispatch; a crash or uncertain result quarantines this mapping.
      this.db.prepare('INSERT INTO registry_changes VALUES (?,?,?,?)').run(row.id, row.store, p.user, method);
      return await broker.call(broker.grant, method, params);
    } finally { await worker.stop(); }
  }
  #publish(id, apply) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      apply();
      this.db.prepare('DELETE FROM registry_changes WHERE project=?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async create(who, { name }) {
    const p = who();
    authorizeProject(p, 'create');
    const release = this.fence(`registration:${p.user}`);
    let releaseQuota;
    try {
      const used = this.db.prepare(`SELECT (SELECT count(*) FROM projects WHERE owner=?) +
        (SELECT count(*) FROM registry_changes WHERE owner=? AND action='register') AS n`).get(p.user, p.user);
      requireThat(used.n < 8, 429, 'project_limit');
      releaseQuota = this.operations?.reserve(p.tenant, 'worker');
      const id = randomUUID();
      const { store } = this.supervisor.allocate(p, randomUUID(), id);
      const created = await this.#manage(who, { id, store }, 'register', { name });
      authorizeProject(who(), 'create');
      requireThat(typeof created.id === 'string' && created.id.length, 503, 'registration_failed');
      this.#publish(id, () => {
        this.db.prepare('INSERT INTO projects(id,tenant,owner,name,store,workspace) VALUES (?,?,?,?,?,?)')
          .run(id, p.tenant, p.user, name, store, created.id);
        this.db.prepare('INSERT INTO project_members VALUES (?,?)').run(id, p.user);
      });
      return { id };
    } finally { releaseQuota?.(); release(); }
  }
  async change(who, id, input) {
    const row = this.get(who(), id, 'manage');
    const release = this.fence(id);
    let releaseQuota;
    try {
      requireThat(row.workspace, 409, 'unregistered');
      if (input.unregister || input.name) releaseQuota = this.operations?.reserve(row.tenant, 'worker');
      if (input.unregister) {
        requireThat(row.archived, 409, 'archive_first');
        const result = await this.#manage(who, row, 'unregister');
        requireThat(result.removed, 503, 'unregister_failed');
        this.#publish(id, () => this.db.prepare('UPDATE projects SET workspace=NULL, revision=revision+1 WHERE id=?').run(id));
      } else if (input.name) {
        await this.#manage(who, row, 'rename', input);
        this.#publish(id, () => this.db.prepare('UPDATE projects SET name=? WHERE id=?').run(input.name, id));
      } else {
        this.db.prepare('UPDATE projects SET archived=?, revision=revision+1 WHERE id=?').run(Number(input.archived), id);
      }
    } finally { releaseQuota?.(); release(); }
  }
}
