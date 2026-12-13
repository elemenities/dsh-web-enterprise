import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  collectRun, confirmReview, policyCode, reportCode, validatePack, validateReceipt, verifyCaptures,
} from '../acceptance/rc1-release-gate.mjs';

const files = ['/check/one.mjs', '/check/two.mjs'];
const [one, two] = files;
const invalidRun = { message: 'invalid-test-run' };

function summary(file, tests, overrides = {}) {
  const counts = { tests, passed: tests, failed: 0, cancelled: 0, skipped: 0, todo: 0, ...overrides };
  return { type: 'test:summary', data: { file, success: true, counts } };
}

const first = summary(one, 1);
const second = summary(two, 2);
const final = summary(undefined, 3);
const focused = [first, second, final];

test('focused counts come from complete entry summaries, not definition paths or stdout', async () => {
  const events = [
    { type: 'test:pass', data: { file: '/check/imported.mjs' } },
    { type: 'test:stderr', data: { message: 'private-sentinel' } },
    second, first, final,
  ];
  assert.deepEqual(await collectRun(events, files), { passed: 3, receipt: undefined });
  for (const paths of [[], [one, one], ['one.mjs', two]]) {
    await assert.rejects(collectRun(focused, paths), invalidRun);
  }
});

test('missing, extra, empty, inconsistent or out-of-order summaries fail closed', async () => {
  const extra = summary('/check/extra.mjs', 1);
  const stdout = { type: 'test:stdout', data: { message: '✔ all passed\nℹ tests 3' } };
  for (const events of [
    [first, summary(undefined, 1)], [first, extra, final], [first, second, extra, summary(undefined, 4)],
    [first, first, second, summary(undefined, 4)], [summary(one, 0), second, summary(undefined, 2)],
    [first, second, summary(undefined, 2)], [first, second, stdout], [...focused, final],
    [first, final, second], [stdout, final], [{ ...first, data: { ...first.data, success: false } }, second, final],
    [summary(one, 1.5), second, summary(undefined, 3.5)], [first, second, summary(undefined, 3, { passed: 2 })],
  ]) await assert.rejects(collectRun(events, files), invalidRun);
});

test('a skip, TODO, failure or interruption overrides success; failed streams drain', async () => {
  for (const field of ['skipped', 'todo', 'cancelled', 'failed']) {
    await assert.rejects(collectRun([summary(one, 1, { [field]: 1 }), second, final], files), invalidRun);
    await assert.rejects(collectRun([first, second, summary(undefined, 3, { [field]: 1 })], files), invalidRun);
  }
  for (const event of [
    { type: 'test:pass', data: { skip: true } }, { type: 'test:pass', data: { todo: 'later' } },
    { type: 'test:fail', data: { message: 'private-sentinel' } }, { type: 'test:interrupted' },
    { type: 'test:summary' },
  ]) {
    let drained = false;
    async function* events() {
      yield event;
      yield* focused;
      drained = true;
    }
    await assert.rejects(collectRun(events(), files), invalidRun);
    assert.equal(drained, true);
  }
  async function* broken() {
    yield* focused;
    throw new Error('private-sentinel');
  }
  await assert.rejects(collectRun(broken(), files), invalidRun);
});

const names = ['picker', 'admin', 'reader', 'revoked-reader', 'settings', 'plugins', 'commands'];
function evidence() {
  return {
    integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
    runtime: 'a'.repeat(64), profile: 'b'.repeat(64),
    cache: { login: 'no-store', session: 'no-store', shell: 'no-store' },
    boots: ['admission', 'without-access', 'seeded', 'registrations', 'restart'],
    contexts: ['admin', 'outsider', 'owner', 'reader', 'new member'],
    captures: names.map(name => [name, 'c'.repeat(64)]),
  };
}

const packed = '/check/packed.mjs';
const identity = { name: 'packed rc.1 web profile', entryFile: packed, testId: 13 };
const log = { type: 'test:log', data: { ...identity, message: 'rc1: packed evidence', data: evidence() } };
const pass = { type: 'test:pass', data: identity };
const summaries = [summary(packed, 1), summary(undefined, 1)];

test('packed evidence requires the same passing test, entry and invocation', async () => {
  const run = events => collectRun(events, [packed], true);
  const complete = [log, pass, ...summaries];
  assert.deepEqual(await run(complete), { passed: 1, receipt: evidence() });
  await assert.rejects(collectRun([log, ...focused], files), invalidRun);
  for (const events of [
    [pass, ...summaries], [log, ...summaries], [{ ...log, type: 'test:stdout' }, pass, ...summaries],
    [log, ...complete], [log, pass, pass, ...summaries], [...complete, { type: 'test:fail' }],
    [log, pass, summary(packed, 2), summary(undefined, 2)],
    [{ ...log, data: { ...log.data, data: { ...evidence(), boots: [] } } }, pass, ...summaries],
  ]) await assert.rejects(run(events), invalidRun);
  for (const change of [{ entryFile: one }, { name: 'another test' }, { testId: 14 }, { testId: '13' }]) {
    await assert.rejects(run([{ ...log, data: { ...log.data, ...change } }, pass, ...summaries]), invalidRun);
    await assert.rejects(run([log, { ...pass, data: { ...pass.data, ...change } }, ...summaries]), invalidRun);
  }
});

test('package manifest covers all snapshot sources and excludes tests, dependencies and evidence', () => {
  const sources = ['lib/index.js', 'lib/client.js', 'src/core/index.ts', 'lib/host/stream-access.js',
    ...['auth-local', 'api-enterprise-remotes', 'connection-enterprise', 'session-access', 'ui-enterprise'].map(name => `lib/host/${name}.js`)];
  const files = ['package.json', 'README.md', 'cordis.patch.yml', ...sources].map(path => ({ path }));
  const pack = { name: '@duiba/dsh-web-enterprise', integrity: evidence().integrity, filename: 'plugin.tgz', files };
  validatePack(pack, sources);
  for (const missing of files) {
    assert.throws(() => validatePack({ ...pack, files: files.filter(row => row !== missing) }, sources), /invalid-package/);
  }
  for (const path of ['test/smoke.test.mjs', 'acceptance/rc1.mjs', 'node_modules/pkg/x.js', 'reader.png', 'lib/client.js']) {
    assert.throws(() => validatePack({ ...pack, files: [...files, { path }] }, sources), /invalid-package/);
  }
  assert.throws(() => validatePack({ ...pack, filename: '../plugin.tgz' }, sources), /invalid-package/);
});

test('receipt requires no-store for all identity-bearing responses and complete evidence', () => {
  validateReceipt(evidence());
  for (const key of ['login', 'session', 'shell']) {
    for (const value of ['absent', 'private', 'other']) {
      const receipt = evidence();
      receipt.cache[key] = value;
      assert.throws(() => validateReceipt(receipt), { message: 'invalid-packed-evidence' });
    }
  }
  for (const change of [
    r => { r.boots.pop(); }, r => { r.boots.reverse(); }, r => { r.contexts[1] = 'reader'; },
    r => { r.contexts.pop(); }, r => { r.captures.pop(); }, r => { r.captures[0] = r.captures[1]; },
    r => { r.captures[0][0] = 'failure'; }, r => { r.captures[0][0] = 'private-sentinel'; },
    r => { r.captures[0][1] = 'D'.repeat(64); }, r => { r.captures[0].push('extra'); },
    r => { r.integrity += '='; }, r => { r.integrity = 'sha512-YQ=='; },
    r => { r.runtime = 'A'.repeat(64); }, r => { r.profile = 'a'.repeat(63); },
    r => { r.cache.login = 'private-sentinel'; }, r => { delete r.cache.shell; },
    r => { r.cache.extra = 'absent'; }, r => { r.extra = 'private-sentinel'; },
  ]) {
    const receipt = evidence();
    change(receipt);
    assert.throws(() => validateReceipt(receipt), { message: 'invalid-packed-evidence' });
  }
});

test('only the seven original regular PNG files can earn and retain review credit', t => {
  const root = mkdtempSync(join(tmpdir(), 'rc1-captures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const hash = data => createHash('sha256').update(data).digest('hex');
  const captures = names.map(name => [name, hash(bytes)]);
  const check = () => verifyCaptures(root, captures);
  const reject = () => assert.throws(check, { message: 'invalid-captures' });
  for (const name of names) writeFileSync(join(root, `${name}.png`), bytes);
  check();
  const extra = join(root, 'failure.png');
  writeFileSync(extra, bytes);
  reject();
  rmSync(extra);
  const picker = join(root, 'picker.png');
  rmSync(picker);
  reject();
  symlinkSync(join(root, 'admin.png'), picker);
  reject();
  rmSync(picker);
  writeFileSync(picker, Buffer.concat([bytes, Buffer.from('changed')]));
  reject();
  for (const bad of [Buffer.alloc(0), Buffer.from('private-sentinel')]) {
    writeFileSync(picker, bad);
    captures[0][1] = hash(bad);
    reject();
  }
});

test('review requires a complete, exact answer; EOF and stream errors settle', { timeout: 2000 }, async () => {
  async function review(answer) {
    const input = new PassThrough();
    const pending = confirmReview(input, new PassThrough());
    if (answer instanceof Error) input.destroy(answer);
    else input.end(answer);
    return pending;
  }
  await review('REVIEWED\n');
  for (const answer of [
    '\n', 'reviewed\n', 'REVIEWED extra\n', 'REVIEWED \n', 'private-sentinel\n',
    undefined, 'REVIEWED', new Error('private-sentinel'),
  ]) await assert.rejects(review(answer), { message: 'incomplete-review' });

  const input = new PassThrough();
  const interrupted = confirmReview(input, new PassThrough());
  input.destroy();
  await assert.rejects(interrupted, { message: 'incomplete-review' });
  await assert.rejects(confirmReview(input, new PassThrough()), { message: 'incomplete-review' });

  const output = new PassThrough();
  const broken = confirmReview(new PassThrough(), output);
  output.destroy(new Error('private-sentinel'));
  await assert.rejects(broken, { message: 'incomplete-review' });
});

test('only two clear policies permit GO; errors outrank holds', () => {
  const expected = [[0, 1, 2], [1, 1, 1], [2, 1, 2]];
  for (const unary of [0, 1, 2]) {
    for (const direct of [0, 1, 2]) assert.equal(policyCode(unary, direct), expected[unary][direct]);
    for (const invalid of [undefined, '0', -1, 3]) {
      assert.equal(policyCode(unary, invalid), 1);
      assert.equal(policyCode(invalid, unary), 1);
    }
  }
});

test('policy reports require matching clear text or complete single-line holds', () => {
  const clear = 'No recorded unary policy blockers';
  const held = 'HOLD target-contract namespace/method';
  assert.equal(reportCode('unary', { code: 0, lines: [clear] }), 0);
  assert.equal(reportCode('direct', { code: 0, lines: ['No recorded direct policy blockers'] }), 0);
  assert.equal(reportCode('unary', { code: 2, lines: [held] }), 2);
  assert.equal(reportCode('direct', { code: 2, lines: ['HOLD sensitive-cache auth', 'HOLD sensitive-cache frontend'] }), 2);
  assert.equal(reportCode('direct', { code: 0, lines: [clear] }), 1);
  assert.equal(reportCode('unknown', { code: 2, lines: [held] }), 1);
  for (const report of [
    undefined, { code: '2', lines: [held] }, { code: 0, lines: [held] }, { code: 0, lines: [clear, clear] },
    { code: 2, lines: [] }, { code: 2, lines: [clear, held] }, { code: 2, lines: [`${held}\nGO`] },
    { code: 2, lines: ['HOLD a b c'] }, { code: 2, lines: [`${held}\x1b[2J`] },
    { code: 2, lines: [null] }, { code: 2, lines: new Array(1) },
  ]) assert.equal(reportCode('unary', report), 1);
});
