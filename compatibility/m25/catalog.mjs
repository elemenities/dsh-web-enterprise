import { createHash, randomUUID } from 'node:crypto';
import { authorize, canMode, requireThat } from './contract.mjs';

// No message bodies or native envelopes in the enterprise catalog. Personal
// search is title-only. Both search and pagination operate on the owned set.
export class Catalog {
  #cursors = new Map();
  constructor(db, projects) {
    this.db = db;
    this.projects = projects;
    // A private M25 store was unique per personal conversation. Only explicit
    // project sessions may share a store. Preserve all prior rows as Chat.
    const schema = `CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, native TEXT UNIQUE NOT NULL,
      store TEXT NOT NULL, title TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'running',
      mode TEXT NOT NULL DEFAULT 'chat' CHECK(mode IN ('chat','standard')), project TEXT REFERENCES projects(id)
    ) STRICT;`;
    const columns = db.prepare('PRAGMA table_info(conversations)').all();
    if (columns.length && !columns.some(c => c.name === 'mode')) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE conversations RENAME TO personal_v1;
        ${schema}
        INSERT INTO conversations(id,tenant,owner,native,store,title,archived,deleted,changed,status)
          SELECT id,tenant,owner,native,store,title,archived,deleted,changed,status FROM personal_v1;
        DROP TABLE personal_v1;
        COMMIT;`);
    }
    db.exec(`${schema}
    CREATE UNIQUE INDEX IF NOT EXISTS personal_store ON conversations(store) WHERE project IS NULL;
    CREATE INDEX IF NOT EXISTS owned ON conversations(tenant,owner,deleted,archived,changed DESC,id);
    CREATE INDEX IF NOT EXISTS shared ON conversations(project,deleted,archived,changed DESC,id);
    CREATE TABLE IF NOT EXISTS sends (
      tenant TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL,
      id TEXT NOT NULL, attempt TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
      PRIMARY KEY(tenant,owner,key)
    ) STRICT;
    BEGIN IMMEDIATE;
    UPDATE conversations SET status='failed' WHERE status='running';
    UPDATE sends SET state='blocked' WHERE state IN ('allocating','owned');
    COMMIT;`);
  }
  resource(principal, action, id) {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id=? AND tenant=?').get(id, principal.tenant);
    if (row?.project) {
      const project = this.projects.get(principal, row.project);
      requireThat(project.store === row.store, 409, 'store_mismatch');
      row.workspace = project.workspace ?? 'retired';
      row.revision = project.revision;
      if (['send', 'answer'].includes(action)) requireThat(!project.archived && project.workspace, 409, 'project_closed');
    }
    authorize(principal, action, row);
    return row;
  }
  lastAttempt(id) {
    return this.db.prepare('SELECT attempt FROM sends WHERE id=? ORDER BY rowid DESC LIMIT 1').get(id).attempt;
  }
  list(principal, { q = '', archived = 'false', cursor, project = null }) {
    const membership = project && this.projects.get(principal, project);
    const modes = ['chat', 'standard'].filter(mode => canMode(principal, mode, !!project));
    requireThat(modes.length && (!q || principal.grants.has('search')));
    const { user, tenant } = principal;
    const where = `tenant=? AND ${project ? 'project=?' : 'project IS NULL AND owner=?'} AND mode IN (SELECT value FROM json_each(?))`;
    const params = [tenant, project ?? user, JSON.stringify(modes)];
    const revision = this.db.prepare(`SELECT max(changed) AS n FROM conversations WHERE ${where}`).get(...params).n;
    const scope = JSON.stringify([tenant, user, principal.revision, project, membership?.revision, revision, q, archived]);
    let offset = 0;
    if (cursor) {
      const saved = this.#cursors.get(cursor);
      requireThat(saved?.scope === scope && saved.expires > Date.now(), 409, 'stale_cursor');
      offset = saved.offset;
    }
    const items = this.db.prepare(`SELECT id,title,archived,mode,owner FROM conversations
      WHERE ${where} AND deleted=0 AND archived=? AND instr(lower(title),lower(?))>0
      ORDER BY changed DESC,id LIMIT 21 OFFSET ?`).all(...params, Number(archived === 'true'), q, offset);
    let next = null;
    if (items.length > 20) {
      items.pop();
      next = randomUUID();
      if (this.#cursors.size >= 256) this.#cursors.delete(this.#cursors.keys().next().value);
      this.#cursors.set(next, { scope, offset: offset + 20, expires: Date.now() + 60_000 });
    }
    return { items: items.map(({ id, title, archived, mode, owner }) => ({
      id, title, archived: Boolean(archived), ...(mode !== 'chat' && { mode }), ...(project && { mine: owner === user }),
    })), next };
  }
  change(principal, id, patch) {
    const op = patch.deleted ? 'delete' : patch.title ? 'rename' : 'archive';
    const row = this.resource(principal, op, id);
    requireThat(row.status !== 'running', 409, 'busy');
    this.db.prepare(`UPDATE conversations SET title=?,archived=?,deleted=?,changed=(SELECT max(changed)+1 FROM conversations)
      WHERE id=? AND owner=? AND tenant=?`).run(patch.title ?? row.title, Number(patch.archived ?? row.archived),
      Number(!!patch.deleted), id, principal.user, principal.tenant);
  }
  // The idempotency key covers the operation AND the target, not just text.
  receipt(principal, id, input) {
    const identity = [id, input.text, input.mode, input.model];
    if (input.project) identity.push(input.project);
    const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const previous = this.db.prepare('SELECT * FROM sends WHERE tenant=? AND owner=? AND key=?')
      .get(principal.tenant, principal.user, input.key);
    if (previous) {
      requireThat(previous.digest === digest, 409, 'payload_conflict');
      // Only a published mapping may be returned after an interrupted turn.
      // Never replay it or allocate a replacement under the same key.
      if (previous.state === 'blocked') {
        requireThat(this.db.prepare('SELECT 1 FROM conversations WHERE id=? AND tenant=? AND owner=?')
          .get(previous.id, principal.tenant, principal.user), 409, 'uncertain');
      }
    }
    return { previous, digest };
  }
  claim(principal, id, key, digest, attempt) {
    this.db.prepare(`INSERT INTO sends VALUES (?,?,?,?,?,?,'allocating')`).run(principal.tenant, principal.user, key, digest, id, attempt);
  }
  own(principal, row, input, first, attempt) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const changed = this.db.prepare('SELECT coalesce(max(changed),0)+1 AS next FROM conversations').get().next;
      if (first) {
        this.db.prepare(`INSERT INTO conversations(id,tenant,owner,native,store,title,changed,mode,project) VALUES(?,?,?,?,?,?,?,?,?)`)
          .run(row.id, principal.tenant, principal.user, row.native, row.store, input.text.slice(0, 64), changed,
            input.mode, input.project ?? null);
      } else {
        const fresh = this.resource(principal, 'send', row.id);
        requireThat(!fresh.archived && fresh.status !== 'running', 409, 'busy');
        this.db.prepare("UPDATE conversations SET status='running', changed=? WHERE id=?").run(changed, row.id);
      }
      this.db.prepare("UPDATE sends SET state='owned' WHERE attempt=?").run(attempt);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  finish(id, attempt, status) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE conversations SET status=? WHERE id=? AND status='running' AND
        EXISTS(SELECT 1 FROM sends WHERE id=? AND attempt=? AND state='owned')`).run(status, id, id, attempt);
      this.db.prepare('UPDATE sends SET state=? WHERE attempt=?').run(status === 'failed' ? 'blocked' : 'finished', attempt);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
