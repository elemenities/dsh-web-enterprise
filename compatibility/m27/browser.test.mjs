// Synthetic browser markers stay in the disposable test context.
import { chromium } from 'playwright';
import { X509Certificate, createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tls } from '../m25/lab.mjs';
import { clean } from '../m25/client.mjs';
import { temporaryLab } from './fixtures.mjs';

const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
// Only empty views may be captured. Never rely on a screenshot mask.
async function shot(page, name) {
  assert.equal(await feedBodies(page).count(), 0);
  await page.screenshot({ path: join(process.env.M24_ROOT, `m27-${name}.png`) });
}
const feedBodies = (page) => page.locator('#temp-feed .msg-body');
const feedText = (page) => page.locator('#temp-feed .msg-body').allInnerTexts();
const statusKind = (page) => page.locator('#temp-status').getAttribute('data-kind');

async function noStorage(page) {
  const sinks = await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length,
    databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  assert.deepEqual(sinks, { local: 0, session: 0, databases: 0, caches: 0, workers: 0 });
}

test('Chrome: temporary Chat is an authorized-only retention policy, never a durable chat', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true,
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--no-proxy-server', '--disable-background-networking'] });
  t.after(() => browser.close());
  const lab = await temporaryLab(t);
  const errors = [];
  const open = async (name, mobile = false) => {
    const context = await browser.newContext({ viewport: mobile ? { width: 375, height: 720 } : { width: 1180, height: 760 },
      hasTouch: mobile, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(lab.origin);
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await page.getByRole('link', { name, exact: true }).click();
    await page.locator('body[data-view="signed-in"]').waitFor();
    return page;
  };
  const send = async (page, text) => {
    const outgoing = page.waitForRequest(r => r.method() === 'POST' && /\/temporary\/[^/]+\/messages$/.test(r.url()));
    await page.locator('#temp-message').fill(text);
    await page.locator('#temp-send').click();
    const request = await outgoing;
    const payload = request.postDataJSON();
    assert.deepEqual(Object.keys(payload).sort(), ['key', 'mode', 'model', 'text']);
    assert.equal(payload.mode, 'chat');
    assert.equal(payload.model, 'local');
    assert.match(payload.key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  };

  // --- authorization gate: the entry exists only for granted logins ---
  const alice = await open('Alice');
  assert.equal(await alice.locator('#temporary').isVisible(), false);
  await alice.goto(lab.origin + '/#temporary');
  await alice.reload();
  await alice.locator('#room[open] #temp-status[data-kind="ended"]').waitFor();
  assert.equal(await alice.locator('#temp-message').isVisible(), false);
  await alice.close();
  const tess = await open('Tess', true);
  await noStorage(tess);
  await tess.locator('#menu').click();

  // --- notice text: provider, downloads, reload, disconnect ---
  const opening = tess.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/temporary'));
  await tess.locator('#temporary').click();
  const notice = await tess.locator('#temp-notice').innerText();
  assert.match(notice, /provider/i);
  assert.match(notice, /download/i);
  assert.match(notice, /reload/i);
  assert.match(notice, /disconnect/i);

  const created = await opening;
  assert.equal(created.headers()['cache-control'], 'no-store');
  assert.equal(created.status(), 200);
  const roomBody = await created.text();
  clean(roomBody);
  const granted = JSON.parse(roomBody);
  assert.deepEqual(Object.keys(granted).sort(), ['expiresAt', 'id']);
  assert.equal(Number.isSafeInteger(granted.expiresAt), true);
  assert.equal(await tess.locator('#room').isVisible(), true);
  assert.equal(await tess.locator('#temp-feed .msg').count(), 0);
  await tess.locator('#temp-message:enabled').waitFor();
  assert.equal(await statusKind(tess), 'ready');
  const lease = Number.isSafeInteger(granted.expiresAt) ? granted.expiresAt - Date.now() : 0;
  assert.ok(lease > 0 && lease <= 20_000, 'absolute TTL must be a bounded future lease');

  await shot(tess, 'active');
  // --- one authorized send; the synthetic reply contains reply:input ---
  const prompt = `temporary ${randomUUID()}`;
  await send(tess, prompt);
  await tess.locator('#temp-feed .msg-assistant:not(.msg-draft)').waitFor();
  await tess.locator('#temp-message:enabled').waitFor();
  const bodies = await feedText(tess);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].includes(prompt), true);
  assert.equal(bodies[1].startsWith('reply:' + prompt), true);
  assert.equal(await statusKind(tess), 'ready');
  // No history row: the room is not a persistent conversation.
  assert.equal(await tess.locator('#history-list .convo-select').count(), 0);

  // --- two tabs of one login share the room; the second never provisions ---
  const twin = await tess.context().newPage();
  twin.setDefaultTimeout(10_000);
  const rejoined = [];
  twin.on('response', r => {
    if (r.url().includes('/temporary')) rejoined.push({ method: r.request().method(), status: r.status() });
  });
  await twin.goto(lab.origin + '/#temporary');
  await feedBodies(twin).nth(1).waitFor();
  assert.equal(rejoined.some(item => item.method === 'POST'), false, 'rejoin must not provision');
  assert.deepEqual((await feedText(twin)).at(-1).startsWith('reply:' + prompt), true);
  assert.equal(await twin.locator('#temp-notice').count(), 1);

  // --- reload: the implicit GET rejoins, never creates ---
  const reloads = [];
  tess.on('response', r => {
    if (r.url().includes('/temporary')) reloads.push({ method: r.request().method(), status: r.status() });
  });
  await tess.reload();
  await feedBodies(tess).nth(1).waitFor();
  assert.ok(reloads.length > 0 && reloads.every(item => item.method === 'GET'), 'reload may only rejoin');
  assert.equal((await feedText(tess)).at(-1).startsWith('reply:' + prompt), true);
  assert.equal(await statusKind(tess), 'ready');

  // Back may rejoin only after a fresh authorized read, not cached DOM.
  await tess.goto(lab.origin + '/style.css');
  const restored = tess.waitForResponse(r => r.request().method() === 'GET' && r.url().endsWith('/temporary'));
  await tess.goBack();
  assert.equal((await restored).status(), 200);
  await feedBodies(tess).nth(1).waitFor();
  await noStorage(tess);

  // --- explicit end clears both the live view and the room ---
  const ending = tess.waitForResponse(r => r.request().method() === 'DELETE' && /\/temporary\/[^/]+$/.test(r.url()));
  await tess.locator('#temp-stop').click();
  assert.equal((await ending).status(), 200);
  await tess.locator('#temp-status[data-kind="ended"]').waitFor();
  assert.equal(await feedBodies(tess).count(), 0);
  assert.equal(await tess.locator('#temp-message').inputValue(), '');
  await shot(tess, 'ended');
  await noStorage(tess);
  await twin.locator('#temp-status[data-kind="ended"]').waitFor();
  assert.equal(await feedBodies(twin).count(), 0);

  // --- after ending: GET on reload reports expired and recovers nothing ---
  const expired = [];
  tess.on('response', r => {
    if (r.url().includes('/temporary')) expired.push(r.status());
  });
  await tess.reload();
  await tess.locator('#room[open]').waitFor();
  await tess.locator('#temp-status[data-kind="ended"]').waitFor();
  assert.ok(expired.includes(410), 'rejoin of an ended room must be refused');
  assert.equal(await feedBodies(tess).count(), 0);
  assert.equal(await tess.locator('#temp-message').inputValue(), '');

  // --- a persistent New chat is explicit, distinct and unaffected ---
  await tess.locator('#temp-close').click();
  assert.equal(await tess.locator('#room').isVisible(), false);
  await tess.locator('#menu').click();
  await tess.locator('#new-chat').click();
  await tess.locator('#message').fill('persistent check');
  const persistent = tess.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/conversations'));
  await tess.locator('#message').press('Enter');
  assert.equal((await persistent).status(), 200);
  await tess.getByText('reply:persistent check').waitFor();
  await tess.locator('.convo-select').waitFor({ state: 'attached' });
  assert.equal(await tess.locator('#history-list .convo-select').count(), 1);
  await tess.close();

  // --- the unauthorized login stays unauthorized while the room was live ---
  const deniedCheck = await open('Alice');
  assert.equal(await deniedCheck.locator('#temporary').isVisible(), false);
  assert.equal(await deniedCheck.locator('#room').isVisible(), false);
  await deniedCheck.close();
  assert.deepEqual(errors, []);
  await twin.close();
  t.diagnostic('Browser ' + browser.version());
});

// Complement the API/volume sweeps with an actual foreground Chrome view.
// Never save the active page, storage state, network traces or message text.
test('Chrome clears live content and browser storage across the termination matrix', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true,
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--no-proxy-server', '--disable-background-networking'] });
  t.after(() => browser.close());
  for (const reason of ['expiry', 'logout', 'revoke', 'death', 'restart']) {
    await t.test(reason, async sub => {
      const lab = await temporaryLab(sub, { ttlMs: reason === 'expiry' ? 6500 : 20_000 });
      const context = await browser.newContext();
      sub.after(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      await page.goto(lab.origin);
      await page.getByRole('link', { name: 'Sign in', exact: true }).click();
      await page.getByRole('link', { name: 'Tess', exact: true }).click();
      await page.locator('#temporary').waitFor();
      await noStorage(page);
      const opened = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/temporary'));
      await page.locator('#temporary').click();
      const { id } = await (await opened).json();
      const room = lab.rooms.live(id);
      const marker = randomUUID();
      await page.locator('#temp-message:enabled').fill(marker);
      await page.locator('#temp-send').click();
      await page.locator('#temp-feed .msg-assistant:not(.msg-draft)').waitFor();
      await page.locator('#temp-message:enabled').fill(randomUUID());
      assert.ok((await feedText(page)).at(-1).includes(marker));
      await noStorage(page);
      if (reason === 'logout') {
        const twin = await context.newPage();
        await twin.goto(lab.origin);
        await twin.locator('#sign-out').click();
        await twin.locator('body[data-view="signed-out"]').waitFor();
      } else if (reason === 'revoke') {
        lab.directory.change(lab.provider.issuer, 'tess', { denied: ['temporary'] });
      } else if (reason === 'death') await room.worker.kill();
      else if (reason === 'restart') await lab.restart();
      await page.locator('#temp-feed:empty').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#temp-message').inputValue(), '');
      assert.equal(await page.locator('#temp-message').isEnabled(), false);
      assert.equal((await page.locator('body').textContent()).includes(marker), false);
      await noStorage(page);
      await room.ending;
      assert.equal(lab.db.prepare('SELECT count(*) AS n FROM conversations').get().n, 0);
    });
  }
});
