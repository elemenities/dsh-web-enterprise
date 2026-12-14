import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [reference, candidate] = process.argv.slice(2);
const load = (root, file) => import(pathToFileURL(resolve(root, file)));
const { targets, invalidTargets } = await load(reference, 'test/unary-targets.mjs');
const [before, after] = await Promise.all([reference, candidate].map(root => load(root, 'lib/host/session-mutations.js')));
assert.deepEqual(Object.keys(after), Object.keys(before));
for (const id of ['READ_DENIAL', 'WORKSPACE_DENIAL', 'WORKSPACE_REQUIRED']) {
  assert.deepEqual(after[id], before[id]);
  assert.ok(Object.isFrozen(after[id]));
}
for (const [endpoint, build, read] of targets) {
  const rule = after.unaryTargetRule(endpoint);
  assert.equal(rule.permission, read ? 'canRead' : 'canWrite', endpoint);
  assert.ok(Object.isFrozen(rule));
  assert.equal(after.unaryTarget(rule, build('shared')), 'shared');
  for (const args of invalidTargets(build)) {
    assert.equal(after.unaryTarget(rule, args), undefined, endpoint);
    assert.equal(before.unaryTargetRule(endpoint).target(args), undefined, endpoint);
  }
}
for (const method of ['rename', 'fork', 'selectModel', 'prompt', 'updateQueue', 'cancel']) {
  const rule = after.unaryTargetRule(`session/${method}`);
  assert.equal(rule.permission, 'canWrite');
  assert.equal(rule.target({ sessionId: 'other', request: { sessionId: 'mine' } }), 'mine');
  assert.equal(rule.target({ sessionId: 'mine' }), undefined);
}
for (const key of ['constructor', '__proto__', ['session/prompt'], { toString: () => 'session/create' }, undefined]) {
  assert.equal(after.isBoundOperation(key), false);
  assert.equal(after.unaryTargetRule(key), undefined);
}
for (const args of [{}, { request: {} }, { request: { workspaceId: ' ' } }, { workspaceId: 'a' }]) {
  assert.equal(after.creationWorkspace(args), undefined);
}
assert.equal(after.creationWorkspace({ request: { workspaceId: 'a' } }), 'a');
assert.equal(after.workspaceCreateScope({ request: { path: '/' } }), undefined);
assert.equal(after.workspaceCreateScope({ request: { scopeId: '' } }), null);
assert.equal(after.workspaceCreateScope({ request: { scopeId: 'group' } }), 'group');
console.log('Typed policy: target shapes, aliases, access modes, reservations and refusal contracts match');
