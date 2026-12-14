import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { authorizeProject } from '../m25/contract.mjs';
import { Directory } from '../m25/identity.mjs';
import { employees } from './fixtures.mjs';
import { Vault } from './vault.mjs';

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const directory = new Directory(employees.map(item => ({ ...item, issuer: 'test' })));
  const principal = subject => ({ ...directory.resolve({ issuer: 'test', subject, groups: ['employees'] }), user: subject });
  const vault = new Vault(db, (p, id, action) => {
    const row = [P, Q].includes(id) && { id, tenant: 'north', owner: 'dev', member: p.user, workspace: 'registered', archived: false };
    authorizeProject(p, action, row);
    return row;
  });
  return { vault, directory, principal, dev: principal('dev'), mate: principal('mate'), reader: principal('reader') };
}

test('file and artifact metadata come from stored bytes and server action, not upload fields', t => {
  const { vault, dev, mate } = setup(t);
  const first = vault.put(dev, P, { name: 'notes.txt', text: 'hello 世界', artifact: true });
  const second = vault.put(mate, P, { name: 'mate.txt', text: 'plain' }, true);
  assert.deepEqual(vault.list(mate, P), [
    { id: first.id, name: 'notes.txt', bytes: 12, artifact: false, canDelete: false },
    { id: second.id, name: 'mate.txt', bytes: 5, artifact: true, canDelete: true },
  ]);
  assert.deepEqual(vault.read(mate, P, first.id), { name: 'notes.txt', text: 'hello 世界' });
  vault.remove(dev, P, second.id);
  assert.throws(() => vault.read(mate, P, second.id), /not_found/);
});

test('membership does not imply file rights and revoked writers cannot delete', t => {
  const { vault, directory, principal, mate, reader } = setup(t);
  assert.throws(() => vault.list(reader, Q), /denied/);
  const file = vault.put(mate, Q, { name: 'y.txt', text: 'x' });
  directory.change('test', 'mate', { denied: ['file.write'] });
  const revoked = principal('mate');
  assert.equal(vault.list(revoked, Q)[0].canDelete, false);
  assert.throws(() => vault.remove(revoked, Q, file.id), /denied/);
  assert.throws(() => vault.put(revoked, Q, { name: 'z.txt', text: 'x' }), /denied/);
});

test('only uploader or project owner with management permission may delete', t => {
  const { vault, directory, principal, dev, mate } = setup(t);
  const own = vault.put(dev, P, { name: 'owner.txt', text: 'a' });
  const member = vault.put(mate, P, { name: 'member.txt', text: 'b' });
  directory.change('test', 'dev', { denied: ['project.manage'] });
  const plainOwner = principal('dev');
  assert.throws(() => vault.remove(plainOwner, P, member.id), /denied/);
  vault.remove(plainOwner, P, own.id);
  assert.deepEqual(vault.list(plainOwner, P).map(f => f.id), [member.id]);
});

test('fixed .txt allowlist rejects nested paths, controls, nontext, archives and case aliases', t => {
  const { vault, dev } = setup(t);
  for (const [name, text] of [
    ['../evil.txt', 'x'], ['sub/dir.txt', 'x'], ['sub\\dir.txt', 'x'], ['/abs.txt', 'x'], ['no-ext', 'x'], ['a.zip', 'x'],
    ['nul\u0000.txt', 'x'], ['zip.txt', 'PK\u0003\u0004'], ['bin.txt', 'x\u0001y'], ['ctrl.txt', 'a\u007fb'],
    ['over.txt', 'x'.repeat(8193)], ['empty.txt', ''], ['surrogate.txt', '\uD800x'],
  ]) assert.throws(() => vault.put(dev, P, { name, text }), { status: 400 });
  vault.put(dev, P, { name: 'plain-name_1.txt', text: 'x' });
  assert.throws(() => vault.put(dev, P, { name: 'Plain-Name_1.txt', text: 'y' }), /duplicate_name/);
});

test('atomic quotas: 8 files and 32768 bytes per project, deletion returns only that slot', t => {
  const { vault, dev } = setup(t);
  for (let i = 0; i < 8; i++) vault.put(dev, P, { name: `f${i}.txt`, text: 'a' });
  assert.throws(() => vault.put(dev, P, { name: 'f9.txt', text: 'a' }), /quota_files/);
  vault.remove(dev, P, vault.list(dev, P)[0].id);
  vault.put(dev, P, { name: 'f9.txt', text: 'a' });
  for (let i = 0; i < 4; i++) vault.put(dev, Q, { name: `q${i}.txt`, text: 'ü'.repeat(4096) });
  assert.throws(() => vault.put(dev, Q, { name: 'q4.txt', text: 'x' }), /quota_bytes/);
  assert.equal(vault.list(dev, Q).length, 4);
  assert.equal(vault.list(dev, P).length, 8);
});

test('cross-project reads and non-identifiers are refused', t => {
  const { vault, mate, dev } = setup(t);
  const other = vault.put(mate, Q, { name: 'other.txt', text: 'private' });
  assert.throws(() => vault.read(dev, P, other.id), /not_found/);
  assert.throws(() => vault.read(dev, Q, '../other.txt'), /not_found/);
  assert.throws(() => vault.list(dev, 'not-a-uuid'), /not_found/);
});
