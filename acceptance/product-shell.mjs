// Installed Stillroom, after the M33 API smoke. Observe requests from outside
// the page and all catalog reservations, including unpublished ones.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const focused = page => page.evaluate(() => document.activeElement.id);
const send = async (page, text) => {
  await page.locator('#message').fill(text);
  await page.locator('#message').press('Enter');
};
async function signIn(page, origin, subject) {
  await page.locator('#oidc').click();
  await page.getByRole('link', { name: subject }).click();
  await page.waitForURL(origin + '/');
  await page.locator('#app').waitFor();
}

async function checkLayout(page) {
  const { overflow, contrast } = await page.evaluate(() => {
    const luminance = color => color.match(/\d+/g).slice(0, 3).reduce((sum, value, index) => {
      const c = Number(value) / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
    const contrast = ['.hero', '.mode', '#message', '#new-chat', '#logout'].map(selector => {
      const el = document.querySelector(selector);
      let bg = el;
      while (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement;
      const a = luminance(getComputedStyle(el).color);
      const b = luminance(getComputedStyle(bg).backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    return { overflow: document.documentElement.scrollWidth > innerWidth, contrast };
  });
  assert.equal(overflow, false);
  assert.ok(contrast.every(ratio => ratio >= 4.5), 'text contrast below 4.5:1');
  return Math.min(...contrast).toFixed(2);
}

export async function exerciseShell({ origin, browser, store, password }) {
  const db = new DatabaseSync(join(store, 'catalog.sqlite'), { readOnly: true });
  const all = db.prepare('SELECT id, status FROM conversations');
  const issues = [];
  try {
    for (const [name, width, height, colorScheme] of [['desktop', 1280, 800, 'light'], ['mobile', 390, 844, 'dark']]) {
      const mobile = name === 'mobile';
      const page = await browser.newPage({ viewport: { width, height }, colorScheme, hasTouch: mobile, reducedMotion: 'reduce' });
      page.setDefaultTimeout(15_000);
      page.on('pageerror', error => issues.push(error.name));
      let creates = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url() === `${origin}/api/v1/conversations`) creates++;
      });
      await page.goto(origin);
      await page.locator('#login').waitFor();
      assert.equal(await page.locator('#password').inputValue(), '');
      // Same display name, distinct principals. Only the OIDC account has
      // conversations from the API run. Observe the first list and its reload.
      const catalog = async () => {
        const response = await page.waitForResponse(r => r.url() === `${origin}/api/v1/conversations` &&
          r.request().method() === 'GET');
        assert.equal(response.status(), 200);
        return (await response.json()).items;
      };
      const localLogin = async () => {
        await page.screenshot({ path: 'stillroom-login.png' });
        await page.locator('#username').fill('alice');
        await page.locator('#password').fill(password);
        await page.locator('#local button').click();
        await page.locator('#app').waitFor();
      };
      const [items] = await Promise.all([catalog(), mobile ? signIn(page, origin, 'Alice') : localLogin()]);
      if (mobile) assert.ok(items.length > 0);
      else assert.deepEqual(items, []);
      const listed = items.length;
      const [reloaded] = await Promise.all([catalog(), page.reload()]);
      assert.deepEqual(reloaded, items);
      if (listed) await page.locator('#history button').nth(listed - 1).waitFor({ state: 'attached' });
      else assert.equal(await page.locator('#history-region').isVisible(), false);
      await page.locator('#empty').waitFor();
      assert.equal(await page.locator('#account').textContent(), 'alice');
      const contrast = await checkLayout(page);
      assert.doesNotMatch(await page.locator('#app').innerText(), /workspace|projects|temporary|agent|terminal|admin|directory/i);
      if (mobile) {
        await page.locator('#menu').click();
        assert.equal(await focused(page), 'close-nav');
        assert.ok(await page.locator('#main').evaluate(el => el.inert));
        await page.keyboard.press('Escape');
        assert.equal(await focused(page), 'menu');
        await page.locator('#menu').click();
        await page.locator('#close-nav').click();
        assert.equal(await focused(page), 'menu');
      }
      const before = new Set(all.all().map(row => row.id));
      const added = () => all.all().filter(row => !before.has(row.id));
      for (let i = 0; i < 2; i++) {
        await page.locator('#message').fill('abandoned draft');
        if (mobile) await page.locator('#menu').click();
        await page.locator('#new-chat').click();
        assert.equal(await focused(page), 'message');
        assert.equal(await page.locator('#message').inputValue(), '');
      }
      assert.equal(creates, 0);
      assert.equal(added().length, 0);
      await page.locator('#logout').focus();
      await page.keyboard.press('Alt+Shift+N');
      assert.equal(await focused(page), 'message');
      await send(page, 'Outline **three ideas** for `winter`.');
      await page.waitForFunction(() => document.querySelector('article.assistant.draft div')?.textContent === 'reply:');
      const answer = page.locator('article.assistant:not(.draft)');
      await answer.waitFor();
      assert.equal(await answer.locator('strong').textContent(), 'three ideas');
      assert.equal(await answer.locator('code').textContent(), 'winter');
      assert.equal(await page.locator('#stop').isVisible(), false);
      assert.equal(creates, 1);
      assert.deepEqual(added().map(row => row.status), ['completed']);
      const selected = page.locator('#history button[aria-current="true"]');
      await selected.waitFor({ state: 'attached' });
      assert.equal(await page.locator('#history button').count(), listed + 1);
      await page.screenshot({ path: `stillroom-${name}.png` });

      // Resume exactly the new row, not an arbitrary item in UUID order.
      if (mobile) await page.locator('#menu').click();
      await selected.click();
      await answer.waitFor();
      assert.equal(await answer.locator('code').textContent(), 'winter');
      if (!mobile) {
        await send(page, '<img src=x> [x](javascript:void) <b>raw</b>\n```\n<code>literal</code>\n```');
        await answer.nth(1).waitFor();
        assert.match(await answer.nth(1).textContent(), /<img src=x>/);
        assert.equal(await answer.nth(1).locator('pre code').textContent(), '<code>literal</code>');
        assert.equal(await page.locator('#transcript img, #transcript a, #transcript b').count(), 0);
        assert.equal(creates, 1);
      }
      await page.keyboard.press('Alt+Shift+N');
      await send(page, 'cancel');
      await page.locator('article.assistant.draft').waitFor();
      await page.locator('#stop').click();
      await page.locator('#status').filter({ hasText: 'Stopped.' }).waitFor();
      assert.equal(await page.locator('article.assistant').count(), 0);
      assert.deepEqual(added().map(row => row.status).sort(), ['aborted', 'completed']);
      await page.locator('#logout').click();
      await page.locator('#login-error').filter({ hasText: 'Signed out' }).waitFor();
      await signIn(page, origin, 'Admin');
      await page.locator('#denied').waitFor();
      for (const id of ['new-chat', 'composer', 'sidebar', 'menu']) assert.equal(await page.locator('#' + id).isVisible(), false);
      await page.keyboard.press('Alt+Shift+N');
      assert.notEqual(await focused(page), 'message');
      assert.equal(creates, 2);
      assert.equal(issues.length, 0, 'uncaught browser exception');
      await page.context().close();
      console.log(`Browser ${browser.version()}: ${width}x${height} ${colorScheme}, minimum sampled contrast ${contrast}:1, drafts, stream, Markdown, history, stop and denied admin passed`);
    }
  } finally {
    db.close();
    await browser.close();
  }
}
