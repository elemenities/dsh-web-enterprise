import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:http';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { refused } from './rc1-fetch.mjs';

const shells = ['/', '/index.html', '/%69ndex.html'];
const misses = [
  '/login/child', '/m13-missing.js', '/open-in-app-other', '/favicon.svg/child', '/plugins/m13-missing.js',
  '/plugins/@deepseek-ai/dsh-client-modules/client-missing.js?rev=missing',
];
const foreign = 'https://untrusted.invalid';
const json = 'application/json';
const html = 'text/html';
const sessionPath = '/api/auth/session';
const loginPath = '/api/auth/login';
const logoutPath = '/api/auth/logout';

// Shared with the browser's actual response witnesses. A parameterized directive
// (for example private="field") is not the required unqualified directive.
export function privateNoStore(header) {
  if (!header || header.includes('"')) return false;
  const directives = header.toLowerCase().split(',').map(value => value.trim());
  return directives.includes('private') && directives.includes('no-store')
    && !directives.some(value => /^(public|s-maxage)(?:\s|=|$)/.test(value));
}

function identityCache(response) {
  assert.ok(privateNoStore(response.headers.get('cache-control')));
  return 'no-store';
}

// Keep transport errors, assertion operands and JSON parse excerpts out of the test reporter.
// Private caching is required by default; opt out only for upstream or public responses.
async function check(pending, label, status, type, inspect, { location = null, cookie = false, owned = true, audit = false } = {}) {
  let response;
  try {
    response = await pending;
    const { headers } = response;
    assert.ok(response.status === status && headers.get('location') === location);
    assert.ok(!type || headers.get('content-type')?.split(';')[0].trim().toLowerCase() === type);
    assert.ok(cookie ? headers.getSetCookie().length === 1 : !headers.has('set-cookie'));
    const scopes = headers.get('x-dsh-audit-scopes');
    assert.ok(audit ? /^[0-9a-f]{64}$/.test(scopes) : scopes === null);
    return await inspect(response, owned ? identityCache(response) : undefined);
  } catch {
    if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    throw new Error(label);
  }
}

async function empty(response) {
  assert.ok((await response.bytes()).length === 0);
}

function denied(pending, status, method = 'GET') {
  return check(pending, 'direct-admission', status, null, response => refused(response, method, { status }), { owned: false });
}

export function authError(pending, status, code) {
  return check(pending, `direct-auth-${code}`, status, json, async response => {
    const body = await response.json();
    assert.ok(body.code === code && typeof body.message === 'string' && body.message.trim() && Object.keys(body).length === 2);
  });
}

function loginForm(pending, notice) {
  return check(pending, 'direct-form', 200, html, async response => {
    const page = await response.text();
    const form = /<form\b[^>]*\sid="form"[^>]*>/.exec(page)?.[0];
    assert.ok(form && form.includes(' method="post"') && form.includes(' action="/login"')
      && /<input\s[^>]*\bname="username"/.test(page)
      && /<input\s[^>]*\bname="password"/.test(page) && !page.includes('__DSH_BOOT__'));
    if (notice) assert.ok(page.includes('M13 &lt;test&gt; &amp;') && !page.includes(notice));
  });
}

// Only the headers change. Connect to the scratch loopback listener, never to the supplied authority.
async function authorityGet(api, path, headers) {
  const request = get(api.origin + path, {
    headers: { 'accept-encoding': 'identity', ...headers }, signal: AbortSignal.timeout(5000),
  });
  const [res] = await once(request, 'response');
  request.on('error', error => res.destroy(error));
  try {
    return new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers });
  } catch (error) {
    res.destroy();
    throw error;
  }
}

export async function checkGuest(api, wrongPassword) {
  const { request, origin } = api;
  await loginForm(request('/login'));
  const notice = 'M13 <test> &';
  await loginForm(request(`/login?error=${encodeURIComponent(notice)}`), notice);
  await check(request('/login', null, undefined, {}, 'HEAD'), 'direct-form-head', 200, html, empty);
  await rejectPost(api, '/login');
  await checkIcon(api);
  // The pinned fallback's dynamic auth selector decodes the URL before admission.
  await check(request('/assets/%'), 'direct-malformed-path', 400, null, empty, { owned: false });
  await checkSession(api, undefined, false);
  for (const path of ['/api/auth', '/api/auth/missing']) await authError(request(path), 404, 'not-found');
  for (const path of [loginPath, logoutPath]) await authError(request(path), 405, 'method-not-allowed');
  await authError(request(sessionPath, null, {}), 405, 'method-not-allowed');

  const failLogin = (body, status, code) => authError(request(loginPath, null, body), status, code);
  await failLogin({ username: 'admin', password: wrongPassword }, 401, 'invalid-credentials');
  await failLogin(Buffer.from('{'), 400, 'invalid-json');
  await failLogin({ username: 'admin' }, 400, 'invalid-request');
  await failLogin(Buffer.from('{}'.padEnd(4096)), 400, 'invalid-request');
  await failLogin(Buffer.from('{}'.padEnd(4097)), 413, 'payload-too-large');
  // One nonexistent login bucket in the fresh profile, independent of the next admin login.
  const absent = { username: 'm13-lockout', password: 'dummy' };
  for (let i = 0; i < 10; i++) await failLogin(absent, 401, 'invalid-credentials');
  await failLogin(absent, 429, 'rate-limited');

  for (const path of [...shells, ...misses, '/%6cogin', '/%66avicon.svg', '/plugins', '/plugins/%',
    '/api', '/api/auth-other', '/api%2fauth/session', '/api/session/list', '/api/remote.mux']) {
    await denied(request(path), 401);
  }
  await denied(request('/', null, undefined, {}, 'POST'), 401, 'POST');
  for (const path of ['/open-in-app', '/open-in-app/m13-missing']) await denied(request(path), 403);
  for (const path of ['/', '/login', sessionPath, '/favicon.svg']) {
    for (const headers of [{ host: 'untrusted.invalid' }, { origin: foreign }, { origin, 'sec-fetch-site': 'cross-site' }]) {
      await denied(authorityGet(api, path, headers), 403);
    }
  }
}

export function readLogin(res, username, diag) {
  return check(res, 'direct-login', 200, json, async (response, cache) => {
    const header = response.headers.get('set-cookie');
    const match = /^dsh_session=([^;]+); HttpOnly; SameSite=Strict; Path=\/; Max-Age=[1-9]\d*$/.exec(header);
    const body = await response.json();
    const { principal, expiresAt } = body;
    assert.ok(match && body.authenticated === true && Object.keys(body).length === 3
      && principal.username === username && typeof principal.userId === 'string' && principal.userId.trim()
      && typeof expiresAt === 'string' && Date.parse(expiresAt) > Date.now() && !JSON.stringify(body).includes(match[1]));
    diag('login', cache);
    return { principal, cookie: header.split(';')[0] };
  }, { cookie: true });
}

export function checkSession(api, user, authenticated, access = true) {
  const audit = authenticated && access && user.principal.roles.includes('admin');
  return check(api.request(sessionPath, user), 'direct-session', 200, json, async (response, cache) => {
    const expected = authenticated ? { authenticated, principal: user.principal } : { authenticated };
    assert.ok(isDeepStrictEqual(await response.json(), expected));
    if (authenticated) api.diag('session', cache);
  }, { audit });
}

export function checkLogout(api, user) {
  return check(api.request(logoutPath, user, {}), 'direct-logout', 200, json, async response => {
    assert.ok(response.headers.get('set-cookie') === 'dsh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
      && isDeepStrictEqual(await response.json(), { authenticated: false }));
  }, { cookie: true });
}

export async function checkInvalidated(api, user, scripts) {
  await checkSession(api, user, false);
  for (const path of shells) await denied(api.request(path, user), 401);
  await rejectScripts(api, user, scripts);
}

export function checkShell(api, user, path = '/', method = 'GET') {
  return check(api.request(path, user, undefined, {}, method), 'direct-shell', 200, html, async (response, cache) => {
    api.diag('shell', cache);
    if (method === 'HEAD') return empty(response);
    const page = await response.text();
    assert.ok(page.includes('id="root"') && page.includes('globalThis["__DSH_BOOT__"]'));
    return page;
  });
}

// Only the external script elements in the pinned shell. Preserve the combo's second '?' and ordered query.
export function scriptPaths(page, origin) {
  try {
    let dist, plugin;
    for (const [, attributes] of page.matchAll(/<script\b([^>]*)>[\s\S]*?<\/script>/gi)) {
      const src = /\ssrc=["']([^"']+)["']/i.exec(attributes)?.[1];
      if (!src) continue;
      const url = new URL(src.replaceAll('&amp;', '&'), origin + '/');
      if (url.origin !== origin || url.username || url.password || /[#\\\s]/.test(src)) break;
      const type = /\stype=["']([^"']+)["']/i.exec(attributes)?.[1];
      const path = url.pathname + url.search;
      if (type === 'module' && /^\/assets\/.+\.js$/.test(url.pathname)) dist ??= path;
      if ((!type || type === 'text/javascript') && /^\/plugins\/\?\?[^&]+\/client\.js&rev=[^&]+$/.test(path)) plugin ??= path;
      if (dist && plugin) return { dist, plugin };
    }
  } catch {
    // Invalid URLs can contain the entire resource list.
  }
  throw new Error('invalid-direct-script');
}

function rejectPost(api, path, user) {
  return check(api.request(path, user, undefined, {}, 'POST'), 'direct-method', 405, null, async response => {
    assert.ok(response.headers.get('allow') === 'GET, HEAD');
    await empty(response);
  }, { owned: path === '/login' }); // WebServer itself answers unsupported resource methods.
}

function checkIcon(api, path = '/favicon.svg', user) {
  return check(api.request(path, user), 'direct-icon', 200, 'image/svg+xml', async response => {
    assert.ok((await response.bytes()).length);
  }, { owned: path !== '/favicon.svg' });
}

async function rejectScripts(api, user, { dist, plugin, map, etag }) {
  for (const path of [dist, plugin, map]) {
    await denied(api.request(path, user), 401);
    await denied(api.request(path, user, undefined, {}, 'HEAD'), 401, 'HEAD');
  }
  await denied(api.request(dist, user, undefined, { 'if-none-match': etag }), 401);
}

// Fetch transparently decodes gzip. Require identical complete scripts without retaining them.
async function scriptDigest(response) {
  const hash = createHash('sha256');
  let started = false;
  for await (const chunk of response.body) {
    if (!started) {
      assert.ok(chunk.length && !/^\s*</.test(new TextDecoder().decode(chunk.subarray(0, 256))));
      started = true;
    }
    hash.update(chunk);
  }
  assert.ok(started);
  return hash.digest('hex');
}

async function checkScript(api, user, path, kind) {
  const label = `direct-${kind}`;
  let etag, digest;
  function validator(response) {
    if (kind !== 'dist') return;
    const tag = response.headers.get('etag');
    assert.ok(/^W\/"[^"\s]+"$/.test(tag) && (!etag || tag === etag));
    etag = tag;
  }
  for (const encoding of ['identity', 'gzip']) {
    const pending = api.request(path, user, undefined, { 'accept-encoding': encoding });
    await check(pending, label, 200, 'text/javascript', async response => {
      validator(response);
      assert.ok(response.headers.get('content-encoding') === (encoding === 'gzip' ? 'gzip' : null));
      const current = await scriptDigest(response);
      assert.ok(!digest || digest === current);
      digest = current;
    });
  }
  await check(api.request(path, user, undefined, {}, 'HEAD'), label, 200, 'text/javascript', async response => {
    validator(response);
    await empty(response);
  });
  await rejectPost(api, path, user);
  await denied(api.request(path, user, undefined, { origin: foreign }), 403);
  await denied(api.request(path, null, undefined, {}, 'POST'), 401, 'POST');
  if (kind === 'dist') {
    for (const method of ['GET', 'HEAD']) {
      const pending = api.request(path, user, undefined, { 'if-none-match': etag }, method);
      await check(pending, 'direct-validator', 304, null, async response => {
        validator(response);
        await empty(response);
      });
    }
  }
  return etag;
}

export async function checkSignedIn(api, admin) {
  await checkSession(api, admin, true);
  for (const method of ['GET', 'HEAD']) {
    await check(api.request('/login', admin, undefined, {}, method), 'direct-redirect', 302, null, empty, { location: '/' });
  }
  await rejectPost(api, '/login', admin);
  for (const path of ['/api', '/api/remote.mux']) {
    await check(api.request(path, admin), 'direct-api-miss', 404, 'text/plain', async response => {
      assert.ok(await response.text() === 'not found');
    }, { owned: false });
  }
  const page = await checkShell(api, admin);
  for (const path of shells) {
    if (path !== '/') await checkShell(api, admin, path);
    await checkShell(api, admin, path, 'HEAD');
  }
  await rejectPost(api, '/', admin);
  await checkIcon(api, '/%66avicon.svg', admin);
  for (const path of misses) await check(api.request(path, admin), 'direct-static-miss', 404, null, empty);
  const { dist, plugin } = scriptPaths(page, api.origin);
  const etag = await checkScript(api, admin, dist, 'dist');
  await checkScript(api, admin, plugin, 'plugin');
  const map = plugin.replaceAll('/client.js', '/client.js.map');
  await check(api.request(map, admin, undefined, {}, 'HEAD'), 'direct-plugin-map', 200, json, empty);
  const scripts = { dist, plugin, map, etag };
  await rejectScripts(api, undefined, scripts);
  await rejectScripts(api, { cookie: `dsh_session=${'0'.repeat(64)}` }, scripts);
  return scripts;
}

export async function checkUnavailable(api, user) {
  await checkSession(api, user, true);
  await checkSession(api, await api.login(api.accounts.admin), true, false);
  for (const path of [...shells, '/assets/missing.js', '/plugins/missing.js']) {
    await denied(api.request(path), 401);
    await denied(api.request(path, user), 503);
  }
  await loginForm(api.request('/login'));
  await checkIcon(api);
  await denied(api.request('/api/session/list', user, {}), 503, 'POST');
}

export async function checkTrustedHost(api) {
  const headers = { host: 'm13.invalid', origin: 'http://m13.invalid' };
  await denied(authorityGet(api, '/login', headers), 403);
  await denied(authorityGet(api, sessionPath, headers), 403);
  await denied(authorityGet(api, sessionPath, { 'x-forwarded-proto': 'https' }), 403);
  await checkSession(api, undefined, false);
  await denied(authorityGet(api, sessionPath, { host: 'untrusted.invalid' }), 403);
}
