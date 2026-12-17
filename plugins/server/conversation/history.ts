import type { DatabaseSync } from 'node:sqlite'
import { ApiError, type Snapshot } from '../../../packages/contracts/chat.js'

// Keep the original column layout for M34 rollback. Native transcripts are
// never indexed or copied here; only explicitly assigned titles are searchable.
export type HistoryFilter = { q: string; archived: boolean; after?: string | undefined }
export type HistoryItem = { id: string; status: Snapshot['status']; title: string; archived: boolean }
export type HistoryPage = { items: HistoryItem[]; next: string | null }
export type HistoryChange = { title: string } | { archived: boolean } | { confirm: string }

const page = 20
const prefix = 8
const missing = () => new ApiError(404, 'not_found')
const now = () => new Date().toISOString()

export function initializeHistory(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS history (
    id TEXT PRIMARY KEY REFERENCES conversations(id), title TEXT NOT NULL,
    archived INTEGER NOT NULL CHECK(archived IN (0,1)), deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
    mode TEXT NOT NULL CHECK(mode='chat'), preset TEXT NOT NULL CHECK(preset='chat'), created TEXT NOT NULL, changed TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS history_personal ON history(deleted,archived,id);
  CREATE TRIGGER IF NOT EXISTS history_created AFTER INSERT ON conversations BEGIN
    INSERT INTO history (id,title,archived,deleted,mode,preset,created,changed)
    VALUES (NEW.id,'Chat ' || substr(NEW.id,1,${prefix}),0,0,'chat','chat',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;`)
  // Rows created before this table existed, and any insert that happened
  // without it, are backfilled from the opaque identifier only.
  db.prepare(`INSERT OR IGNORE INTO history (id,title,archived,deleted,mode,preset,created,changed)
    SELECT c.id,'Chat ' || substr(c.id,1,${prefix}),0,0,'chat','chat',?,? FROM conversations c`).run(now(), now())
}

export function listHistory(db: DatabaseSync, tenant: string, owner: string, filter: HistoryFilter): HistoryPage {
  // Use the same owned set for both the cursor and page. instr treats SQL
  // wildcards literally. SQLite lower() folds ASCII; other text matches exactly.
  const scope = `FROM conversations c JOIN history h USING(id)
    WHERE c.tenant=? AND c.owner=? AND c.published=1 AND h.deleted=0 AND h.archived=?
    ${filter.q ? 'AND instr(lower(h.title),lower(?))>0' : ''}`
  const params = [tenant, owner, Number(filter.archived), ...(filter.q ? [filter.q] : [])]
  if (filter.after && !db.prepare(`SELECT 1 ${scope} AND c.id=?`).get(...params, filter.after)) throw missing()
  const rows = db.prepare(`SELECT c.id,c.status,h.title ${scope} AND c.id>? ORDER BY c.id LIMIT ?`)
    .all(...params, filter.after ?? '', page + 1)
  const next = rows.length > page ? rows[page - 1]!.id as string : null
  if (next) rows.pop()
  return { items: rows.map(row => ({ id: row.id as string, title: row.title as string,
    status: row.status as Snapshot['status'], archived: filter.archived })), next }
}

export function changeHistory(db: DatabaseSync, id: string, change: HistoryChange): void {
  if ('confirm' in change) {
    // Hide the retained native store from both M35 and M34 in one commit.
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = db.prepare(`UPDATE conversations SET published=0 WHERE id=? AND published=1`).run(id)
      if (!result.changes) throw missing()
      db.prepare(`UPDATE history SET deleted=1,changed=? WHERE id=?`).run(now(), id)
      db.prepare('DELETE FROM recovery WHERE id=?').run(id)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return
  }
  if ('archived' in change) {
    const result = db.prepare(`UPDATE history SET archived=?,changed=? WHERE id=? AND deleted=0`).run(change.archived ? 1 : 0, now(), id)
    if (!result.changes) throw missing()
    return
  }
  const result = db.prepare(`UPDATE history SET title=?,changed=? WHERE id=? AND deleted=0`).run(change.title, now(), id)
  if (!result.changes) throw missing()
}