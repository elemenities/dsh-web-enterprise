import assert from 'node:assert/strict';

async function storage(page) {
  assert.deepEqual(await page.evaluate(async () => [localStorage.length, sessionStorage.length,
    (await indexedDB.databases()).length, (await caches.keys()).length,
    (await navigator.serviceWorker.getRegistrations()).length]), [0, 0, 0, 0, 0]);
}

export async function openPage({ browser, origin, password }, name, mobile = false) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    colorScheme: mobile ? 'dark' : 'light', isMobile: mobile, hasTouch: mobile });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(origin());
  if (name === 'admin') {
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: 'Admin', exact: true }).click();
  } else {
    await page.locator('#username').fill(name);
    await page.locator('#password').fill(password);
    await page.locator('#local button').click();
  }
  await page.locator('#app').waitFor();
  return page;
}

// Matrix runs use a real browser login. A second page rejoins the exact
// session, not another cookie for the same subject.
export async function watch(page, origin) {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(10000);
  await tab.goto(origin() + '/#temporary');
  await tab.locator('#temp-feed article.assistant').waitFor();
  await storage(tab);
  await tab.locator('#temp-message').fill('unsent synthetic draft');
  return async () => {
    await tab.waitForFunction(() => !document.querySelector('#temp-feed').childElementCount &&
      !document.querySelector('#temp-message').value, null, { timeout: 26000 });
    await storage(tab);
    await page.context().close();
  };
}

export async function exerciseTemporaryBrowser(ctx, text) {
  for (const name of ['plain', 'nomodel', 'admin']) {
    const page = await openPage(ctx, name);
    assert.equal(await page.locator('#temporary').isHidden(), true);
    assert.equal(await page.locator('#temp-dialog').isHidden(), true);
    await page.context().close();
  }
  for (const mobile of [false, true]) {
    const page = await openPage(ctx, mobile ? 'solo' : 'both', mobile);
    const context = page.context();
    const errors = [];
    let opens = 0, personal = 0;
    context.on('request', request => {
      if (request.method() !== 'POST') return;
      const { pathname } = new URL(request.url());
      if (pathname === '/api/v1/temporary') opens++;
      if (/\/conversations(?:$|\/[^/]+\/messages$)/.test(pathname)) personal++;
    });
    context.on('weberror', () => errors.push('browser exception'));
    context.on('response', response => {
      if (response.url().includes('/api/v1/temporary') && !response.headers()['cache-control']?.includes('no-store')) errors.push('cacheable');
    });
    if (mobile) await page.locator('#menu').click();
    assert.equal(await page.locator('#new-chat').isVisible(), !mobile);
    assert.equal(await page.locator('#chat').isVisible(), !mobile);
    await storage(page);
    await page.locator('#temporary').click();
    await page.locator('#temp-message:enabled').waitFor();
    assert.match(await page.locator('#temp-notice').innerText(), /20 seconds.*disconnect.*reload.*downloads.*providers/i);
    assert.equal(await page.locator('#temp-dialog select, #temp-dialog input[type=file]').count(), 0);
    assert.ok(await page.locator('#temp-dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
    await page.screenshot({ path: mobile ? 'stillroom-temporary-mobile.png' : 'stillroom-temporary.png' });
    await page.locator('#temp-message').fill(text);
    await page.locator('#temp-message').press('Enter');
    const reply = page.locator('#temp-feed article.assistant').filter({ hasText: text });
    await reply.waitFor();
    assert.equal(await page.locator('#temp-feed img').count(), 0);
    await page.reload();
    await reply.waitFor();
    await page.goBack();
    await page.locator('#temp-dialog').waitFor({ state: 'hidden' });
    await page.goForward();
    await reply.waitFor();
    const cleared = await watch(page, ctx.origin);
    await page.locator('#temp-stop').click();
    await page.locator('#temp-status[data-kind=ended]').waitFor();
    assert.equal(await page.locator('#temp-feed article').count(), 0);
    await page.reload();
    await page.locator('#temp-status[data-kind=ended]').waitFor();
    assert.equal(await page.locator('#temp-message').isDisabled(), true);
    assert.equal(opens, 1);
    assert.equal(personal, 0);
    assert.deepEqual(errors, []);
    await storage(page);
    await cleared();
  }
  console.log('Temporary browser: independent grants, desktop/mobile disclosure, GET-only navigation, two-tab stop and empty storage passed');
}
