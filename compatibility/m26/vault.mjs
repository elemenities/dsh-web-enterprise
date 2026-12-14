// M26.C managed project file storage. Content is stored as SQLite bytes,
// never on a host filesystem, so path traversal, symlink and extraction
// races cannot occur by design. Every operation rechecks the current project
// row through the caller's synchronous access(principal, projectId, action)
// resolver: 'files' for list/read, 'upload' for put/remove. Only the uploader
// or an owner holding project.manage may delete. Names are fixed plain
// UTF-8 .txt files in one flat namespace: no nested paths, links, controls,
// archives, nontext or NUL. Quotas are checked inside one transaction so a
// concurrent upload cannot overshoot 8 files / 32768 bytes per project.
import { randomUUID } from 'node:crypto';
import { projectRights, requireThat } from '../m25/contract.mjs';

const MAX_FILES = 8;
const MAX_BYTES = 32_768;
// Plain text only: no controls, DEL or C1 ranges. This rejects NUL and the
// ZIP magic header (PK.. is plain ASCII, but binary payloads never validate).
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}$/;

export class Vault {
  #db; #access;
  constructor(db, access) {
    this.#db = db;
    this.#access = access;
    db.exec(`CREATE TABLE IF NOT EXISTS vault_files (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, project TEXT NOT NULL, owner TEXT NOT NULL,
      name TEXT NOT NULL, artifact INTEGER NOT NULL DEFAULT 0, bytes BLOB NOT NULL,
      UNIQUE(tenant,project,name COLLATE NOCASE)
    ) STRICT`);
  }

  #row(principal, projectId, action) {
    requireThat(typeof projectId === 'string', 404, 'not_found');
    return this.#access(principal, projectId, action);
  }
  #id(value) {
    requireThat(typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
      404, 'not_found');
    return value;
  }

  #text(text) {
    requireThat(typeof text === 'string' && text.length > 0 && Buffer.byteLength(text, 'utf8') <= 8192, 400, 'invalid_text');
    // Fixed .txt allowlist: no controls (NUL), DEL, C1 or lone surrogates.
    requireThat(text.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text),
      400, 'nontext');
    return Buffer.from(text, 'utf8');
  }

  list(principal, projectId) {
    const rights = projectRights(principal, this.#row(principal, projectId, 'files'));
    const rows = this.#db.prepare('SELECT id,name,length(bytes) AS bytes,owner,artifact FROM vault_files WHERE tenant=? AND project=? ORDER BY rowid')
      .all(principal.tenant, projectId);
    return rows.map(({ id, name, bytes, owner, artifact }) => ({
      id, name, bytes, artifact: Boolean(artifact),
      canDelete: rights.upload && (owner === principal.user || rights.manage),
    }));
  }

  read(principal, projectId, id) {
    this.#row(principal, projectId, 'files');
    const row = this.#db.prepare('SELECT name,bytes FROM vault_files WHERE tenant=? AND project=? AND id=?')
      .get(principal.tenant, projectId, this.#id(id));
    requireThat(row, 404, 'not_found');
    return { name: row.name, text: Buffer.from(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength).toString('utf8') };
  }

  put(principal, projectId, { name, text }, artifact = false) {
    this.#row(principal, projectId, 'upload');
    requireThat(typeof name === 'string' && SAFE_NAME.test(name), 400, 'invalid_name');
    requireThat(name.toLowerCase().endsWith('.txt'), 400, 'invalid_name');
    const bytes = this.#text(text);
    const id = randomUUID();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      // Case-insensitive uniqueness: one namespace, never "Notes" and "notes".
      const taken = this.#db.prepare('SELECT 1 FROM vault_files WHERE tenant=? AND project=? AND name=? COLLATE NOCASE')
        .get(principal.tenant, projectId, name);
      requireThat(!taken, 409, 'duplicate_name');
      const used = this.#db.prepare('SELECT count(*) AS files, coalesce(sum(length(bytes)),0) AS total FROM vault_files WHERE tenant=? AND project=?')
        .get(principal.tenant, projectId);
      requireThat(used.files < MAX_FILES, 413, 'quota_files');
      requireThat(used.total + bytes.length <= MAX_BYTES, 413, 'quota_bytes');
      this.#db.prepare('INSERT INTO vault_files (id,tenant,project,owner,name,artifact,bytes) VALUES (?,?,?,?,?,?,?)')
        .run(id, principal.tenant, projectId, principal.user, name, artifact === true ? 1 : 0, bytes);
      this.#db.exec('COMMIT');
    } catch (error) { this.#db.exec('ROLLBACK'); throw error; }
    return { id };
  }

  remove(principal, projectId, id) {
    const row = this.#row(principal, projectId, 'upload');
    const target = this.#db.prepare('SELECT owner FROM vault_files WHERE tenant=? AND project=? AND id=?')
      .get(principal.tenant, projectId, this.#id(id));
    requireThat(target, 404, 'not_found');
    requireThat(target.owner === principal.user || projectRights(principal, row).manage);
    this.#db.prepare('DELETE FROM vault_files WHERE tenant=? AND project=? AND id=?')
      .run(principal.tenant, projectId, id);
    return {};
  }
}