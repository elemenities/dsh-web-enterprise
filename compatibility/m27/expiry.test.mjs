// M27.C Chrome TTL expiration on a temporary-only (Solo) login. The room is
// the sole surface; an absolute lease expires a held turn with no persistent
// fallback, and a stale reload is denied. Synthetic markers only.
import { chromium } from 'playwright';
import { X509Certificate, createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tls } from '../m25/lab.mjs';
import { temporaryLab } from './fixtures.mjs';

const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
const statusKind = (page) => page.locator('#temp-status').getAttribute('data-kind');
const feedBodies = (page) => page.locator('#temp-feed .msg-body');
const feedText = (page) => page.locator('#temp-feed .msg-body').allInnerTexts();

test('Chrome: Solo temporary-only room expires a held turn with no persistent fallback', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true,
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--no-proxy-server', '--disable-background-networking'] });
  t.after(() => browser.close());
  const lab = await temporaryLab(t, { ttlMs: 6500 });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(lab.origin);
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Solo', exact: true }).click();
  await page.locator('body[data-view="signed-in"]').waitFor();

  // --- temporary-only login: the temporary entry is the only surface ---
  assert.equal(await page.locator('#temporary').isVisible(), true);
  assert.equal(await page.locator('#new-chat').isVisible(), false);
  assert.equal(await page.locator('#composer').isVisible(), false);
  assert.equal(await page.locator('#stop').isVisible(), false);
  assert.equal(await page.locator('#history-list .convo-select').count(), 0);

  // Negative control: a granted-but-persistent login does get the persistent
  // surface, so the Solo denials above are real and not a broken UI.
  const tess = await browser.newPage({ viewport: { width: 1180, height: 760 }, reducedMotion: 'reduce' });
  tess.setDefaultTimeout(12_000);
  await tess.goto(lab.origin);
  await tess.getByRole('link', { name: 'Sign in', exact: true }).click();
  await tess.getByRole('link', { name: 'Tess', exact: true }).click();
  await tess.locator('body[data-view="signed-in"]').waitFor();
  assert.equal(await tess.locator('#temporary').isVisible(), true);
  assert.equal(await tess.locator('#new-chat').isVisible(), true);
  assert.equal(await tess.locator('#composer').isVisible(), true);
  await tess.close();

  // --- open the room and hold a running turn with the 'cancel' prompt ---
  const opening = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/temporary'));
  await page.locator('#temporary').click();
  await page.locator('#room[open]').waitFor();
  assert.equal((await opening).status(), 200);
  await page.locator('#temp-message:enabled').waitFor();

  const outgoing = page.waitForRequest(r => r.method() === 'POST' && /\/temporary\/[^/]+\/messages$/.test(r.url()));
  await page.locator('#temp-message').fill('cancel');
  await page.locator('#temp-send').click();
  await outgoing;
  // The fixture emits 'reply:' and then holds the turn until the room ends.
  await page.locator('#temp-feed .msg-assistant.msg-draft').waitFor();
  assert.equal((await feedText(page)).at(-1), 'reply:');
  assert.equal(await statusKind(page), 'running');
  // No persistent composer or history row exists for this login at any point.
  assert.equal(await page.locator('#composer').isVisible(), false);
  assert.equal(await page.locator('#history-list .convo-select').count(), 0);

  // --- the absolute lease expires while the turn is still held ---
  await page.locator('#temp-status[data-kind="ended"]').waitFor();
  assert.equal(await feedBodies(page).count(), 0);
  assert.equal(await page.locator('#temp-message').inputValue(), '');
  assert.equal(await page.locator('#temp-send').isVisible(), false);
  assert.equal(await page.locator('#temp-stop').isVisible(), false);
  assert.equal(await page.locator('#temp-close').isVisible(), true);
  assert.equal(await page.locator('#composer').isVisible(), false);
  assert.equal(await page.locator('#history-list .convo-select').count(), 0);

  // --- a stale reload is denied: the expired room cannot be rejoined ---
  const rejoined = [];
  page.on('response', r => {
    if (r.url().includes('/temporary')) rejoined.push({ method: r.request().method(), status: r.status() });
  });
  await page.reload();
  await page.locator('#room[open]').waitFor();
  await page.locator('#temp-status[data-kind="ended"]').waitFor();
  assert.ok(rejoined.some(item => item.method === 'GET' && item.status === 410), 'stale rejoin must be refused');
  assert.equal(rejoined.some(item => item.method !== 'GET'), false);
  assert.equal(lab.db.prepare('SELECT count(*) AS n FROM conversations').get().n, 0);
  assert.equal(await feedBodies(page).count(), 0);
  assert.equal(await page.locator('#temp-message').inputValue(), '');
  assert.equal(await page.locator('#composer').isVisible(), false);
  assert.equal(await page.locator('#history-list .convo-select').count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
  t.diagnostic('Browser ' + browser.version());
});
