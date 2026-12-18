// M35.C acceptance author. Real OIDC browser journeys against the installed
// profile: history tools, lost acknowledgment, held-turn cancel and Back
// resume. The lead owns the crash/restart and the browser; only contexts are
// closed here. Synthetic markers only; nothing is faked inside the page.
import assert from 'node:assert/strict';

const send = async (page, text) => {
  await page.locator('#message').fill(text);
  await page.locator('#message').press('Enter');
};
// The synthetic model answers each held turn with exactly this text.
const reply = (page, i, text) => page.waitForFunction(([n, t]) => {
  const done = document.querySelectorAll('article.assistant:not(.draft) > div');
  return done.length === n + 1 && done[n].textContent === 'reply:' + t;
}, [i, text]);

export async function exerciseReconnect({ browser, origin }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  // A transcript is never written into browser storage; only the scoped hash.
  const noStorage = async () => assert.deepEqual(
    await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
  try {
    await page.goto(origin);
    await page.locator('#oidc').click();
    await page.getByRole('link', { name: 'Alice' }).click();
    await page.waitForURL(origin + '/');
    await page.locator('#app').waitFor();
    const row = title => page.locator('#history button').filter({ hasText: title });

    // --- History tools on a real OIDC conversation ------------------------
    await send(page, 'rename target');
    await reply(page, 0, 'rename target');
    await page.locator('#rename').click();
    await page.locator('#title').fill('  100%_sure  ');
    await page.locator('#rename-form button[type=submit]').click();
    await row('100%_sure').waitFor({ state: 'attached' });
    await page.locator('#q').fill('100%sure');
    await page.locator('#q').press('Enter');
    await row('100%_sure').waitFor({ state: 'detached' });
    await page.locator('#q').fill('100%_SURE');
    await page.locator('#q').press('Enter');
    await row('100%_sure').waitFor();
    assert.equal(await page.locator('#history button').count(), 1, 'literal search');
    await page.locator('#archive').click();
    await row('100%_sure').waitFor({ state: 'detached' });
    await page.locator('#archived').check();
    await row('100%_sure').waitFor({ state: 'attached' });
    assert.equal(await row('100%_sure').getAttribute('title'), 'Archived');
    await row('100%_sure').click();
    await reply(page, 0, 'rename target');
    assert.equal(await page.locator('#message').isDisabled(), true, 'archived cannot send');
    await page.locator('#archive').click();
    await row('100%_sure').waitFor({ state: 'detached' });
    await page.locator('#archived').uncheck();
    await row('100%_sure').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#message').isDisabled(), false, 'restored');
    await page.screenshot({ path: 'stillroom-history.png' });
    await page.locator('#delete').click();
    await page.locator('#confirm').fill('DELETE');
    await page.locator('#delete-form button[type=submit]').click();
    await row('100%_sure').waitFor({ state: 'detached' });
    await page.locator('#empty').waitFor();
    await noStorage();

    // --- Lost acknowledgment: retry the same key, never duplicate ---------
    let committed;
    const sends = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url() === `${origin}/api/v1/conversations`) sends.push(r.postData());
    });
    // One POST is acknowledged server-side, then the acknowledgment is lost.
    await page.route(`${origin}/api/v1/conversations`, async route => {
      if (route.request().method() !== 'POST' || committed) return route.fallback();
      const response = await route.fetch({ maxRetries: 0 });
      assert.equal(response.status(), 202);
      committed = await response.json();
      await route.abort();
    });
    await page.locator('#message').fill('retry once');
    await page.locator('#send').dblclick();
    await page.locator('#retry').waitFor();
    await page.locator('#retry').click();
    await reply(page, 0, 'retry once');
    await page.unroute(`${origin}/api/v1/conversations`);
    assert.equal(sends.length, 2, 'one failed acknowledgement, one retry');
    assert.equal(sends[1], sends[0]);
    assert.equal(new URL(page.url()).hash, '#chat/' + committed.id);
    assert.equal(await page.locator('article.user').count(), 1);

    // --- Reload and Back during a held turn must read, never POST again.
    await page.locator('#new-chat').click();
    await send(page, 'cancel');
    await page.locator('article.assistant.draft').waitFor();
    const held = page.url();
    assert.match(held, /#chat\/[a-f0-9-]{36}$/);
    await page.reload();
    await page.locator('article.assistant.draft').waitFor();
    await page.locator('#new-chat').click();
    await page.locator('#empty').waitFor();
    await noStorage();
    await page.goBack();
    await page.locator('article.assistant.draft').waitFor();
    await page.locator('#stop').click();
    await page.locator('#status').filter({ hasText: 'Stopped.' }).waitFor();
    assert.equal(await page.locator('article.assistant').count(), 0, 'draft emitted, none retained');
    assert.equal(await page.locator('article.user').count(), 1);
    assert.equal(sends.length, 3, 'navigation resubmitted a held turn');
    assert.equal(page.url(), held, 'Back reopened the same held turn');
    assert.equal(await page.locator('#message').inputValue(), '', 'no resubmit');
    await noStorage();
    if (process.env.REQUEST === 'release') {
      await page.locator('#message').fill('unsent offline draft');
      await context.setOffline(true);
      await page.locator('#login-error').filter({ hasText: 'Offline' }).waitFor();
      assert.equal(await page.locator('#app').isVisible(), false);
      assert.equal(await page.locator('#transcript article').count(), 0);
      assert.equal(await page.locator('#message').inputValue(), '');
      await noStorage();
      await context.setOffline(false);
      await page.locator('#empty').waitFor();
      assert.equal(await page.locator('#account').textContent(), 'alice');
      assert.equal(await page.locator('#message').inputValue(), '');
      assert.equal(sends.length, 3, 'offline recovery posted a new conversation');
      await noStorage();
      console.log('Browser offline clearing and authenticated reconnect passed');
    }
    console.log('Browser history, lost acknowledgement, double click, reload, Back, cancellation and empty storage passed');
  } finally {
    await context.close();
  }
}