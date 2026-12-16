// M28.C QA: real Chrome journeys for the frozen scoped-administration UI
// (admin duty-only login, preview+confirm edits reaching the backend, scoped
// audit, rollback, auditor restriction and denied direct #administration).
// Only empty-content states are captured, and captures never show audit rows.
import { chromium } from 'playwright';
import { X509Certificate, createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tls } from '../m25/lab.mjs';
import { clean, signIn } from '../m25/client.mjs';
import { managedLab } from './fixtures.mjs';

const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const desktop = { width: 1180, height: 760 };
const mobile = { width: 375, height: 720 };
const panel = page => page.locator('#panel[open]');

async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

// Capture only the template section, never the audit log or a preview.
async function shot(page) {
  await page.locator('.management-audit li').first().waitFor();
  await page.locator('.management-health').filter({ hasText: /workers/ }).waitFor();
  assert.equal(await page.locator('.management-error:not([hidden])').count(), 0);
  assert.equal(await page.locator('.management-access li').count(), 0);
  await page.locator('.management-templates').screenshot({ path: join(process.env.M24_ROOT, 'm28-admin.png') });
}

test('Chrome: scoped administration in the real admin UI, desktop and mobile', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true,
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--no-proxy-server', '--disable-background-networking'] });
  t.after(() => browser.close());
  t.diagnostic('Browser ' + browser.version());
  const lab = await managedLab(t);
  const issues = [], responses = [];
  const open = async (subject, viewport = desktop) => {
    const page = await browser.newPage({ viewport, hasTouch: viewport === mobile, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => issues.push(error.name + ': ' + error.message));
    page.on('requestfinished', req => {
      if (req.resourceType() === 'fetch') {
        const path = new URL(req.url()).pathname;
        responses.push(req.response().then(async response => {
          assert.equal(response.headers()['content-type'], 'application/json');
          clean(await response.text(), path === '/api/v1/me' ? '/me' : undefined);
          return path;
        }));
      }
    });
    await page.goto(lab.origin);
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await page.getByRole('link', { name: subject, exact: true }).click();
    await page.locator('body[data-view="signed-in"]').waitFor();
    return page;
  };
  // The admin shell hides conversation controls; the panel still mounts.
  const admin = async (subject = 'Admin', viewport = desktop) => {
    const page = await open(subject, viewport);
    // Mobile keeps the sidebar in the drawer until #menu opens it.
    if (viewport === mobile) {
      await page.locator('#menu').click();
      assert.equal(await page.evaluate(() => document.body.dataset.nav), 'open');
    }
    await page.locator('#account-actions #administration').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#new-chat').isVisible(), false);
    assert.equal(await page.locator('#history').isVisible(), false);
    assert.equal(await page.locator('#chat-title').textContent(), 'Tenant operations');
    await noOverflow(page);
    return page;
  };
  const editGrant = async (page, role, grant, checked) => {
    const group = page.getByRole('group', { name: `Allow for ${role}`, exact: true });
    await group.getByLabel(grant, { exact: true }).setChecked(checked);
  };

  await t.test('admin duty-only login opens administration; preview and confirm reach the backend', async sub => {
    const page = await admin();
    await button(page, 'Administration').click();
    await panel(page).waitFor();
    assert.equal(await page.locator('#panel-title').textContent(), 'Administration');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'panel-close');
    await page.locator('.management-templates .management-row').first().waitFor();
    await shot(page);
    assert.equal(await page.locator('.management-health').textContent(), 'Ready · workers 0 · turns 0 · queued 0 · tokens unavailable');
    assert.equal(await page.locator('#policy-apply').isEnabled(), false);
    assert.equal(await page.locator('.management-audit li').count() > 0, true);

    const revision = (await (await signIn(lab, 'admin')).api('/admin/policy')).revision;
    await editGrant(page, 'assigned', 'file.write', true);
    await button(page, 'Preview access').click();
    await page.locator('.management-access .management-row').first().waitFor();
    assert.equal(await page.locator('#policy-apply').isEnabled(), false);
    const confirm = page.locator('.management-check').filter({ hasText: 'Confirm privilege changes' });
    await confirm.locator('input').setChecked(true);
    assert.equal(await page.locator('#policy-apply').isEnabled(), true);
    // Any later edit silently invalidates the pending preview ticket.
    await editGrant(page, 'assigned', 'file.write', false);
    assert.equal(await page.locator('#policy-apply').isEnabled(), false);
    assert.equal(await page.locator('.management-access li').count(), 0);
    await editGrant(page, 'assigned', 'file.write', true);
    await button(page, 'Preview access').click();
    await page.locator('.management-access .management-row').first().waitFor();
    await confirm.locator('input').setChecked(true);
    const applied = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/admin/apply'));
    await button(page, 'Apply policy').click();
    assert.equal((await (await applied).json()).revision, revision + 1);
    await page.locator('.management-access li').first().waitFor({ state: 'detached' });
    const after = await (await signIn(lab, 'admin')).api('/admin/policy');
    assert.equal(after.revision, revision + 1);
    assert.ok(after.policy.roles.find(r => r.name === 'assigned').allow.includes('file.write'));

    // A custom role plus a group carries the new grant through preview too.
    await page.locator('#management-new-role-name').fill('notetaker');
    await button(page, 'Add role').click();
    await page.locator('.management-roles strong').filter({ hasText: /^notetaker$/ }).waitFor();
    await editGrant(page, 'notetaker', 'tool:note', true);
    await page.locator('#management-new-group-name').fill('reviewers');
    await button(page, 'Add group').click();
    await page.getByLabel('Members for reviewers').selectOption('mate');
    await page.getByLabel('Roles for reviewers').selectOption('notetaker');
    await button(page, 'Preview access').click();
    await page.locator('.management-access .management-row').first().waitFor();
    const preview = await page.evaluate(() => [...document.querySelectorAll('.management-access .management-row')]
      .map(row => [row.querySelector('.management-subject').textContent, row.lastElementChild.textContent]));
    assert.ok(preview.some(([subject, grants]) => subject === 'mate' && grants.includes('tool:note') && grants.includes('project.chat')));
    await confirm.locator('input').setChecked(true);
    const again = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/admin/apply'));
    await button(page, 'Apply policy').click();
    assert.equal((await (await again).json()).revision, revision + 2);
    const stored = await (await signIn(lab, 'admin')).api('/admin/policy');
    assert.deepEqual(stored.policy.roles.find(r => r.name === 'notetaker').allow, ['tool:note']);
    assert.deepEqual(stored.policy.groups.find(g => g.name === 'reviewers'), { name: 'reviewers', roles: ['notetaker'], members: ['mate'] });
    await button(page, 'Close').click();
    await panel(page).waitFor({ state: 'detached' });
  });

  await t.test('rollback restores the previous policy and keeps audit scoped', async sub => {
    const page = await admin();
    await button(page, 'Administration').click();
    await panel(page).waitFor();
    await page.locator('.management-templates .management-row').first().waitFor();
    await page.locator('.management-audit li').first().waitFor();
    const applied = await (await signIn(lab, 'admin')).api('/admin/policy');
    assert.ok(applied.policy.groups.some(g => g.name === 'reviewers'));
    assert.equal(await page.locator('#policy-rollback').isEnabled(), true);
    await button(page, 'Rollback to previous').click();
    await page.locator('.management-access .management-row').first().waitFor();
    assert.match(await page.locator('#policy-status').textContent(), /restore the previous policy and preferences/);
    await page.locator('.management-check').filter({ hasText: 'Confirm privilege changes' }).locator('input').setChecked(true);
    const done = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/admin/apply'));
    await button(page, 'Apply policy').click();
    const data = await (await done).json();
    assert.equal(data.revision, applied.revision + 1);
    // Roll back just the last confirmed edit, not the preceding revision.
    assert.equal(data.canRollback, true);
    assert.ok(data.policy.roles.find(r => r.name === 'assigned').allow.includes('file.write'));
    assert.equal(data.policy.groups.some(g => g.name === 'reviewers'), false);
    assert.equal(data.policy.roles.some(r => r.name === 'notetaker'), false);
    const audit = await (await signIn(lab, 'admin')).api('/admin/audit');
    assert.ok(audit.items.every(row => row.tenant === 'north'));
    assert.ok(audit.items.some(row => row.action === 'policy.apply'));
    assert.ok(audit.items.some(row => row.action === 'policy.rollback'));
    await button(page, 'Close').click();
    await panel(page).waitFor({ state: 'detached' });
  });

  await t.test('keyboard focus returns to the opener and Escape closes', async sub => {
    const page = await admin();
    const trigger = button(page, 'Administration');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await panel(page).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'panel-close');
    await page.keyboard.press('Escape');
    await panel(page).waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'administration');
    assert.equal(await page.evaluate(() => location.hash), '');
  });

  await t.test('mobile menu opens the sidebar and the panel stays overflow-free', async sub => {
    const page = await admin('Admin', mobile);
    // admin() already opened the drawer and verified it; open the panel.
    await page.locator('#account-actions #administration').click();
    await panel(page).waitFor();
    await page.locator('.management-templates .management-row').first().waitFor();
    await noOverflow(page);
    await button(page, 'Close').click();
    await panel(page).waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.body.dataset.nav), 'open');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.body.dataset.nav), undefined);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'menu');
  });

  await t.test('auditor sees audit only and never edits policy', async sub => {
    const page = await admin('Auditor');
    await button(page, 'Audit').click();
    await panel(page).waitFor();
    assert.equal(await page.locator('#panel-title').textContent(), 'Audit');
    await page.locator('.management-audit li').first().waitFor();
    assert.equal(await page.locator('.management-templates').count(), 0);
    assert.equal(await page.locator('#policy-preview').count(), 0);
    assert.equal(await page.locator('#policy-rollback').count(), 0);
    assert.equal(await page.locator('.management-health').count(), 0);
    await button(page, 'Close').click();
    await panel(page).waitFor({ state: 'detached' });
  });

  await t.test('unauthorized Alice gets no administration entry and direct fragments deny', async sub => {
    const page = await open('Alice');
    await page.locator('#account-actions #administration').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#account-actions button').count() > 0, true);
    await page.goto(lab.origin + '/#administration');
    await page.waitForFunction(() => location.hash === '#administration');
    assert.equal(await page.locator('#panel[open]').count(), 0);
    assert.equal(await page.locator('.management').count(), 0);
    assert.equal(await page.locator('#account-actions #administration').count(), 0);
    const direct = await (await signIn(lab, 'alice')).api('/admin/policy', 'GET', undefined, 403);
    assert.equal(direct.code, 'denied');
  });

  assert.ok((await Promise.all(responses)).includes('/api/v1/admin/apply'));
  assert.deepEqual(issues, []);
});
