import { chromium } from 'playwright';
import { X509Certificate, createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laboratory, tls } from './lab.mjs';
import { clean } from './client.mjs';

const shot = (page, name) => page.screenshot({ path: join(process.env.M24_ROOT, name + '.png') });
const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');

test('Chrome: desktop, mobile, two users, administrator, cancellation and revocation', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true,
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--no-proxy-server', '--disable-background-networking'] });
  t.after(() => browser.close());
  const lab = await laboratory(t);
  const issues = [], data = [];
  const open = async (name, mobile = false) => {
    const page = await browser.newPage({ viewport: mobile ? { width: 375, height: 780 } : { width: 1180, height: 760 },
      reducedMotion: 'reduce', hasTouch: mobile });
    page.setDefaultTimeout(10_000);
    page.on('pageerror', e => issues.push(e.name + ': ' + e.message));
    page.on('requestfinished', req => {
      if (req.resourceType() === 'fetch') {
        data.push(req.response().then(async response => {
          assert.equal(response.headers()['content-type'], 'application/json');
          const path = new URL(response.url()).pathname;
          clean(await response.text(), path === '/api/v1/me' ? '/me' : undefined);
          return path;
        }));
      }
    });
    await page.goto(lab.origin);
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await page.getByRole('link', { name, exact: true }).click();
    await page.locator('body[data-view="signed-in"]').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /agent|temporary|project|workspace|terminal|automation|settings/i);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    return page;
  };
  const alice = await open('Alice');
  const composer = alice.getByRole('textbox', { name: 'Message' });
  await alice.locator('#history-empty').waitFor();
  await shot(alice, 'empty');
  for (let i = 0; i < 2; i++) {
    await composer.fill('discard');
    await alice.locator('#new-chat').press('Enter');
    assert.equal(await composer.inputValue(), '');
    assert.equal(await alice.evaluate(() => document.activeElement.id), 'message');
  }
  assert.equal(lab.supervisor.size, 0);
  const text = 'Outline **three ideas** for `winter`';
  await composer.fill(text);
  const sendKeys = [];
  alice.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/conversations')) sendKeys.push(request.postDataJSON().key);
  });
  await alice.context().setOffline(true);
  await composer.press('Enter');
  await alice.getByText(/No confirmation/).waitFor();
  assert.equal(await composer.inputValue(), text);
  await alice.context().setOffline(false);
  const streaming = alice.waitForFunction(() => document.querySelector('.msg-status')?.textContent === 'Thinking…');
  await composer.press('Enter');
  await streaming;
  await alice.locator('.msg-assistant strong').waitFor();
  await alice.locator('#send').waitFor();
  assert.equal(await alice.locator('.msg-assistant code').innerText(), 'winter');
  assert.equal(await alice.locator('.msg').count(), 2);
  assert.equal(sendKeys.length, 2);
  assert.equal(sendKeys[0], sendKeys[1]);
  assert.match(await alice.locator('#mode').innerText(), /Locked/);
  await alice.locator('.convo-select').waitFor();
  await shot(alice, 'desktop');
  await alice.locator('#new-chat').click();
  await alice.locator('#search').fill('winter');
  await alice.waitForResponse(r => r.url().endsWith('?q=winter'));
  await alice.locator('.convo-select').click();
  await alice.locator('.msg-assistant strong').waitFor();
  await composer.fill('<img src=x> [ignore](javascript:bad)\n```js\nconst x = 1;\n```');
  await alice.locator('#send').click();
  await alice.locator('.msg-assistant pre code').waitFor();
  await alice.locator('#send').waitFor();
  assert.equal(await alice.locator('.msg img,.msg a').count(), 0);
  assert.equal(await alice.locator('.msg').count(), 4);
  const bob = await open('Bob', true);
  await bob.locator('#menu').click();
  await bob.locator('#history-empty').waitFor();
  assert.equal(await bob.locator('.convo-select').count(), 0);
  await bob.keyboard.press('Escape');
  assert.equal(await bob.evaluate(() => document.activeElement.id), 'menu');
  await bob.locator('#message').fill('A short walk');
  await bob.locator('#send').dblclick();
  await bob.locator('.msg-assistant').waitFor();
  await bob.locator('#send').waitFor();
  assert.doesNotMatch(await bob.locator('body').innerText(), /winter/);
  assert.equal(await bob.locator('.msg').count(), 2);
  assert.equal(lab.supervisor.size, 2);
  await shot(bob, 'mobile');
  const admin = await open('Admin');
  await admin.getByText(/not available for this account/).waitFor();
  assert.equal(await admin.locator('#message').isVisible(), false);
  assert.equal(await admin.locator('.convo-select').count(), 0);
  await alice.locator('#new-chat').click();
  await composer.fill('cancel');
  await composer.press('Enter');
  await alice.locator('.msg-status').waitFor();
  // Drop the actual browser connection and rejoin the same live attempt.
  await alice.reload();
  await alice.getByRole('button', { name: 'cancel', exact: true }).click();
  await alice.locator('.msg-status').waitFor();
  assert.equal(await alice.locator('.msg-user').count(), 1);
  await alice.locator('#stop').click();
  await alice.getByText(/Stopped\./).waitFor();
  await alice.locator('#sign-out').click();
  await alice.locator('#signin').waitFor();
  assert.equal(await alice.locator('.msg').count(), 0);
  await bob.locator('#message').fill('cancel');
  await bob.locator('#send').click();
  await bob.locator('.msg-status').waitFor();
  lab.directory.change(lab.provider.issuer, 'bob', { disabled: true });
  await bob.getByText(/no longer has access/).waitFor();
  assert.equal(await bob.locator('.msg').count(), 0);
  assert.equal(await bob.locator('#composer').isVisible(), false);
  assert.deepEqual(issues, []);
  const inspected = await Promise.all(data);
  assert.ok(inspected.some(path => path.endsWith('/history')));
  assert.ok(inspected.includes('/api/v1/capabilities'));
  t.diagnostic('Browser ' + browser.version());
});
