import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeProject, canMode, capabilities } from '../m25/contract.mjs';
import { Directory } from '../m25/identity.mjs';
import { employees } from './fixtures.mjs';
import { DatabaseSync } from 'node:sqlite';
import { Catalog } from '../m25/catalog.mjs';

test('membership never grants a mode, membership management, creation or file rights', () => {
  const directory = new Directory(employees.map(item => ({ ...item, issuer: 'test' })));
  const principal = subject => ({ user: subject, ...directory.resolve({ issuer: 'test', subject, groups: ['employees'] }) });
  const ava = principal('ava'), mate = principal('mate'), reader = principal('reader');
  const member = { tenant: 'north', owner: 'dev', member: 'reader', workspace: 'registered' };
  assert.deepEqual(capabilities(ava).modes, ['chat', 'standard']);
  assert.equal(capabilities(ava).projects, false);
  assert.deepEqual(capabilities(mate).modes, ['chat']);
  assert.equal(canMode(mate, 'standard', true), true);
  assert.equal(canMode(reader, 'standard', true), false);
  assert.equal(canMode(reader, 'chat', true), true);
  for (const action of ['create', 'files', 'upload', 'manage', 'mcp', 'delegate']) {
    assert.throws(() => authorizeProject(reader, action, member), /denied/);
  }
  assert.throws(() => authorizeProject(principal('guest'), 'read', member), /not_found/);
  assert.throws(() => authorizeProject(reader, 'read', { ...member, tenant: 'south' }), /not_found/);
  directory.change('test', 'dev', { denied: ['tool:note'] });
  assert.equal(canMode(principal('dev'), 'standard'), false);
  directory.change('test', 'dev', { denied: ['model:local'] });
  assert.equal(canMode(principal('dev'), 'chat', true), false);
  directory.change('test', 'dev', { denied: [], grants: ['read', 'model:local', 'tool:note', 'agent', 'mcp', 'skill', 'subagent'] });
  assert.deepEqual(capabilities(principal('dev')).modes, ['standard']);
  assert.deepEqual([...principal('dev').grants], ['read', 'model:local', 'tool:note', 'agent']);
});

test('M25 metadata migrates once, preserving personal mode, ownership and tombstones', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE conversations (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, native TEXT UNIQUE NOT NULL,
    store TEXT UNIQUE NOT NULL, title TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'running'
  ) STRICT;
  INSERT INTO conversations VALUES ('old','north','dev','native-a','store-a','A',0,0,1,'completed'),
    ('removed','north','dev','native-b','store-b','B',1,1,2,'completed');
  CREATE TABLE projects(id TEXT PRIMARY KEY);`);
  const before = db.prepare('SELECT * FROM conversations ORDER BY changed').all();
  new Catalog(db);
  const reopened = new Catalog(db);
  assert.deepEqual(db.prepare('SELECT * FROM conversations ORDER BY changed').all().map(row => ({ ...row })),
    before.map(row => ({ ...row, mode: 'chat', project: null })));
  const p = { tenant: 'north', user: 'dev', grants: new Set(['read', 'model:local', 'chat']) };
  assert.deepEqual(reopened.list(p, {}).items, [{ id: 'old', title: 'A', archived: false }]);
  assert.throws(() => reopened.list(p, { q: 'A' }), /denied/);
  assert.throws(() => reopened.resource({ ...p, user: 'mate' }, 'history', 'old'), /not_found/);
  assert.throws(() => reopened.resource(p, 'history', 'removed'), /not_found/);
});
