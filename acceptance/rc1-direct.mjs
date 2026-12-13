import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { refused } from './rc1-fetch.mjs';

const shells = ['/', '/index.html'];
const foreign = 'https://untrusted.invalid';
const json = 'application/json';
const html = 'text/html';
const sessionPath = '/api/auth/session';
const loginPath = '/api/auth/login';
const logoutPath = '/api/auth/logout';

// Keep transport errors, assertion operands and JSON parse excerpts out of the test reporter.
async function check(pending, label, status, type, inspect, { location = null, cookie = false } = {}) {
  let response;
  try {
    response = await pending;
    const { headers } = response;
    assert.ok(response.status === status && headers.get('location') === location);
    assert.ok(!type || headers.get('content-type')?.split(';')[0].trim().toLowerCase() === type);
    assert.ok(cookie ? headers.getSetCookie().length === 1 : !headers.has('set-cookie'));
    return await inspect(response);
  } catch {
    if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    throw new Error(label);
  }
}

async function empty(response) {
  assert.ok((await response.bytes()).length === 0);
}

function denied(pending, status, method = 'GET') {
  return check(pending, 'direct-admission', status, null, response => refused(response, method, { status }));
}

function authError(pending, status, code) {
  return check(pending, `direct-auth-${code}`, status, json, async response => {
    const body = await response.json();
    assert.ok(body.code === code && typeof body.message === 'string' && body.message.trim() && Object.keys(body).length === 2);
  });
}

function loginForm(pending, notice) {
  return check(pending, 'direct-form', 200, html, async response => {
    const page = await response.text();
    assert.ok(/<form\s[^>]*\bid="form"/.test(page) && /<input\s[^>]*\bname="username"/.test(page)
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
  await loginForm(request('/login', null, undefined, {}, 'POST'));
  for (const path of ['/login/child', '/m13-missing.js', '/open-in-app-other']) {
    await check(request(path), 'direct-static-miss', 404, null, empty);
  }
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

  for (const path of [...shells, '/api', '/api/auth-other', '/api/session/list', '/api/remote.mux']) {
    await denied(request(path), 401);
  }
  await denied(request('/', null, undefined, {}, 'POST'), 401, 'POST');
  for (const path of ['/open-in-app', '/open-in-app/m13-missing']) await denied(request(path), 403);
  for (const path of ['/', '/login', sessionPath]) {
    for (const headers of [{ host: 'untrusted.invalid' }, { origin: foreign }, { origin, 'sec-fetch-site': 'cross-site' }]) {
      await denied(authorityGet(api, path, headers), 403);
    }
  }
}

function identityCache(response, label, diag) {
  const header = response.headers.get('cache-control');
  const directives = header?.toLowerCase().split(',').map(value => value.split('=')[0].trim()) ?? [];
  assert.ok(!directives.includes('public') && !directives.includes('s-maxage'));
  const policy = directives.includes('no-store') ? 'no-store' : directives.includes('private') ? 'private'
    : header === null ? 'absent' : 'other';
  diag(label, policy);
}

export function readLogin(res, username, diag) {
  return check(res, 'direct-login', 200, json, async response => {
    const header = response.headers.get('set-cookie');
    const match = /^dsh_session=([^;]+); HttpOnly; SameSite=Strict; Path=\/; Max-Age=[1-9]\d*$/.exec(header);
    const body = await response.json();
    const { principal, expiresAt } = body;
    assert.ok(match && body.authenticated === true && Object.keys(body).length === 3
      && principal.username === username && typeof principal.userId === 'string' && principal.userId.trim()
      && typeof expiresAt === 'string' && Date.parse(expiresAt) > Date.now() && !JSON.stringify(body).includes(match[1]));
    identityCache(response, 'login', diag);
    return { principal, cookie: header.split(';')[0] };
  }, { cookie: true });
}

export function checkSession(api, user, authenticated) {
  return check(api.request(sessionPath, user), 'direct-session', 200, json, async response => {
    const expected = authenticated ? { authenticated, principal: user.principal } : { authenticated };
    assert.ok(isDeepStrictEqual(await response.json(), expected));
    if (authenticated) identityCache(response, 'session', api.diag);
  });
}

export function checkLogout(api, user) {
  return check(api.request(logoutPath, user, {}), 'direct-logout', 200, json, async response => {
    assert.ok(response.headers.get('set-cookie') === 'dsh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
      && isDeepStrictEqual(await response.json(), { authenticated: false }));
  }, { cookie: true });
}

export async function checkInvalidated(api, user) {
  await checkSession(api, user, false);
  for (const path of shells) await denied(api.request(path, user), 401);
}

export function checkShell(api, user, path = '/', method = 'GET') {
  return check(api.request(path, user, undefined, {}, method), 'direct-shell', 200, html, async response => {
    identityCache(response, 'shell', api.diag);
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

function rejectResourcePost(api, path, user) {
  return check(api.request(path, user, undefined, {}, 'POST'), 'direct-resource-method', 405, null, async response => {
    assert.ok(response.headers.get('allow') === 'GET, HEAD');
    await empty(response);
  });
}

async function checkScript(api, path, kind) {
  let etag;
  const cache = response => {
    const policy = response.headers.get('cache-control');
    if (kind === 'dist') {
      const tag = response.headers.get('etag');
      assert.ok(policy === 'no-cache' && /^W\/"[^"\s]+"$/.test(tag) && (!etag || tag === etag));
      etag = tag;
    } else {
      assert.ok(isDeepStrictEqual(new Set(policy.split(',').map(value => value.trim())),
        new Set(['public', 'max-age=31536000', 'immutable'])));
    }
  };
  const label = `direct-${kind}`;
  await check(api.request(path), label, 200, 'text/javascript', async response => {
    cache(response);
    const reader = response.body.getReader();
    try {
      const { value } = await reader.read();
      assert.ok(value?.length && !/^\s*</.test(new TextDecoder().decode(value.subarray(0, 256))));
    } finally { await reader.cancel(); }
  });
  await check(api.request(path, null, undefined, {}, 'HEAD'), label, 200, 'text/javascript', async response => {
    cache(response);
    await empty(response);
  });
  await rejectResourcePost(api, path);
  await denied(api.request(path, null, undefined, { origin: foreign }), 403);
  if (kind === 'dist') {
    await check(api.request(path, null, undefined, { 'if-none-match': etag }), 'direct-validator', 304, null, async response => {
      cache(response);
      await empty(response);
    });
  }
}

export async function checkSignedIn(api, admin) {
  await checkSession(api, admin, true);
  await check(api.request('/login', admin), 'direct-redirect', 302, null, empty, { location: '/' });
  for (const path of ['/api', '/api/remote.mux']) {
    await check(api.request(path, admin), 'direct-api-miss', 404, 'text/plain', async response => {
      assert.ok(await response.text() === 'not found');
    });
  }
  const page = await checkShell(api, admin);
  await checkShell(api, admin, '/index.html');
  for (const path of shells) await checkShell(api, admin, path, 'HEAD');
  await rejectResourcePost(api, '/', admin);
  const { dist, plugin } = scriptPaths(page, api.origin);
  await checkScript(api, dist, 'dist');
  await checkScript(api, plugin, 'plugin');
  await check(api.request('/plugins/m13-missing.js'), 'direct-plugin-miss', 404, null, empty);
}

export async function checkUnavailable(api, user) {
  await checkSession(api, user, true);
  for (const path of shells) {
    await denied(api.request(path), 401);
    await denied(api.request(path, user), 503);
  }
  await loginForm(api.request('/login'));
  await check(api.request('/favicon.svg'), 'direct-icon', 200, 'image/svg+xml', async response => {
    assert.ok((await response.bytes()).length);
  });
  await denied(api.request('/api/session/list', user, {}), 503, 'POST');
}

export async function checkTrustedHost(api) {
  const headers = { host: 'm13.invalid', origin: 'http://m13.invalid' };
  await loginForm(authorityGet(api, '/login', headers));
  await authError(authorityGet(api, sessionPath, headers), 403, 'forbidden');
  await checkSession(api, undefined, false);
  await denied(authorityGet(api, sessionPath, { host: 'untrusted.invalid' }), 403);
}
