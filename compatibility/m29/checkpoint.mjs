// Offline, same-issuer rehearsal for the managed lab. No HTTP entry, live
// snapshot, directory discovery, restore over existing data or imported login.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { manifest } from '../m24/migrate.mjs';
import { Supervisor } from '../m25/chat.mjs';
import { scratch } from '../m25/lab.mjs';

const digest = dir => createHash('sha256').update(JSON.stringify(manifest(dir))).digest('hex');
const config = lab => JSON.stringify({ format: 1, ...lab.configuration() },
  (_, value) => value instanceof Map ? [...value] : value);
const principal = row => ({ user: row.owner, tenant: row.tenant });
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// One native store per personal conversation or project (including archived
// records). No ambiguous registration, allocation or incomplete write is safe.
function stores(path) {
  for (const suffix of ['-wal', '-journal', '-shm']) assert.ok(!existsSync(path + suffix), 'unsettled catalog');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(!db.prepare(`SELECT 1 FROM registry_changes
      UNION ALL SELECT 1 FROM conversations WHERE status NOT IN ('completed','aborted')
      UNION ALL SELECT 1 FROM sends WHERE state != 'finished'
      UNION ALL SELECT 1 FROM intent WHERE phase != 'completed'
      UNION ALL SELECT 1 FROM conversations c LEFT JOIN projects p ON p.id=c.project
        WHERE c.project IS NOT NULL AND (p.id IS NULL OR p.tenant!=c.tenant OR p.store!=c.store)
      LIMIT 1`).get(), 'unsettled catalog');
    const rows = db.prepare(`SELECT store,tenant,owner,native,project FROM conversations WHERE project IS NULL
      UNION ALL SELECT store,tenant,owner,id,id FROM projects ORDER BY store`).all();
    assert.equal(new Set(rows.map(r => r.store)).size, rows.length, 'ambiguous volume');
    for (const row of rows) assert.ok(uuid.test(row.store) && uuid.test(row.native), 'invalid volume');
    return rows;
  } finally { db.close(); }
}

export async function capture(lab) {
  await lab.stop();
  assert.ok(lab.stopped && !lab.db.isOpen && !lab.rooms.size);
  const rows = stores(lab.path);
  assert.equal(rows.length, lab.supervisor.size, 'unmapped volume');
  const dir = scratch();
  mkdirSync(join(dir, 'native'));
  for (const row of rows) {
    const target = join(dir, 'native', row.store);
    mkdirSync(target);
    lab.supervisor.find(principal(row), row).snapshot(target);
  }
  copyFileSync(lab.path, join(dir, 'catalog.sqlite'), constants.COPYFILE_EXCL);
  writeFileSync(join(dir, 'config.json'), config(lab), { mode: 0o600, flag: 'wx' });
  // The expected digest stays outside the backup, in the trusted test driver.
  return Object.freeze({ dir, digest: digest(dir) });
}

export async function restore(lab, snapshot, { interrupt = false } = {}) {
  assert.ok(lab.stopped && !lab.db.isOpen, 'stop the controller first');
  const { dir } = snapshot;
  assert.equal(digest(dir), snapshot.digest, 'snapshot digest mismatch');
  assert.ok(readFileSync(join(dir, 'config.json'), 'utf8') === config(lab), 'configuration drift');
  const staging = scratch();
  const path = join(staging, 'catalog.sqlite');
  copyFileSync(join(dir, 'catalog.sqlite'), path, constants.COPYFILE_EXCL);
  const rows = stores(path);
  if (interrupt) {
    // Simulate a controlled interruption after validating the private copy,
    // before the first volume is attached. Never reuse this generation.
    rmSync(staging, { recursive: true });
    throw new Error('interrupted before volume restore');
  }
  const supervisor = new Supervisor(lab.supervisor.lifetime, lab.supervisor.identities);
  for (const row of rows) {
    const source = join(dir, 'native', row.store);
    const box = supervisor.allocate(principal(row), row.native, row.project, { store: row.store, dir: source });
    // Read back as the actual non-root worker, not as the snapshot owner.
    const copy = scratch();
    box.snapshot(copy);
    assert.equal(digest(copy), digest(source), 'volume digest mismatch');
  }
  assert.ok(readFileSync(path).equals(readFileSync(join(dir, 'catalog.sqlite'))), 'catalog mismatch');
  assert.equal(digest(dir), snapshot.digest, 'snapshot changed during restore');
  Object.assign(lab, { path, supervisor });
  await lab.restart();
}
