import assert from 'node:assert/strict';
import { appendFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { signIn } from '../m25/client.mjs';
import { managedLab } from '../m28/fixtures.mjs';
import { capture, restore } from './checkpoint.mjs';

test('an incomplete registry mutation is not a recoverable checkpoint', async t => {
  const lab = await managedLab(t);
  lab.db.exec("INSERT INTO registry_changes VALUES ('partial','unresolved','owner','register')");
  await assert.rejects(capture(lab), /unsettled catalog/);
  assert.ok(lab.stopped);
});

test('refuse active, mismatched, changed or linked snapshots before opening a listener', async t => {
  const lab = await managedLab(t);
  const dev = await signIn(lab, 'dev');
  await dev.api('/preferences', 'POST', { theme: 'dark', simple: true });
  const snapshot = await capture(lab);
  await lab.restart();
  await assert.rejects(restore(lab, snapshot), /stop the controller/);
  await lab.stop();
  lab.directory.change(lab.provider.issuer, 'dev', { disabled: true });
  await assert.rejects(restore(lab, snapshot), /configuration drift/);
  appendFileSync(join(snapshot.dir, 'catalog.sqlite'), 'changed');
  await assert.rejects(restore(lab, snapshot), /digest mismatch/);
  symlinkSync('catalog.sqlite', join(snapshot.dir, 'alias'));
  await assert.rejects(restore(lab, snapshot), /unsafe entry/);
  assert.ok(lab.stopped && !lab.db.isOpen);
});
