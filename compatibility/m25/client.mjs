import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export const prompt = text => ({ key: randomUUID(), text, model: 'local', mode: 'chat' });
const privateData = /(?:\/state\/|\/home\/|\/tmp\/|sessionId|cwd|proof|request\/header|agentPreset|__Host-|\.sqlite|reasoning|workspaceRegistry)/i;
export function clean(text, route) {
  // Only /me issues a 32-byte base64url CSRF value. Its random alphabet
  // can spell "cwd". Never print a response, cookie or SSE frame on failure.
  const visible = route === '/me' ? text.replace(/"csrf":"[\w-]{43}"/, '"csrf":null') : text;
  assert.ok(!privateData.test(visible), 'private data in client response');
}
export const fetchLocal = (url, options) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...options });
export function sessionCookie(response) {
  const field = response.headers.getSetCookie().find(field => field.startsWith('__Host-session='));
  assert.ok(/^__Host-session=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=900$/.test(field), 'invalid session cookie');
  return field.split(';')[0];
}
export async function signIn(lab, user = 'alice', previous = '', status = 303) {
  const { origin } = lab;
  const start = await fetchLocal(origin + '/api/v1/login');
  assert.equal(start.status, 303);
  const login = start.headers.get('set-cookie').split(';')[0];
  const subject = new URL(start.headers.get('location'));
  assert.equal(subject.origin, lab.provider.issuer);
  subject.searchParams.set('fixture', user);
  const consent = await fetchLocal(subject);
  assert.ok([302, 303].includes(consent.status));
  const target = new URL(consent.headers.get('location'));
  assert.equal(target.origin, origin);
  const headers = { cookie: previous ? `${login}; ${previous}` : login };
  const result = await fetchLocal(target, { headers });
  assert.equal(result.status, status);
  if (status !== 303) return;
  const cookie = sessionCookie(result);
  assert.equal((await fetchLocal(target, { headers })).status, 401, 'callback transaction consumed');
  return client(lab, cookie);
}
export async function client(lab, cookie) {
  let csrf;
  const raw = (route, method = 'GET', data, headers = {}) => fetchLocal(lab.origin + '/api/v1' + route, {
    method, headers: { cookie, ...(data === undefined ? {} : { 'content-type': 'application/json', origin: lab.origin, 'x-csrf': csrf }), ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const api = async (route, method, data, status = 200, headers) => {
    const response = await raw(route, method, data, headers);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    clean(text, route);
    const value = JSON.parse(text);
    assert.equal(response.status, status, `${method ?? 'GET'} ${route}: ${response.status} ${value.code ?? ''}`);
    if (status >= 400) {
      assert.deepEqual(Object.keys(value).sort(), ['code', 'requestId', 'version']);
      assert.equal(value.version, 1);
      assert.equal(value.requestId, response.headers.get('x-request-id'));
    }
    return value;
  };
  const me = await api('/me');
  csrf = me.csrf;
  return { me, api, raw, cookie };
}

export async function* stream(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const item = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      clean(item);
      const lines = item.split('\n');
      yield { eventId: lines.find(line => line.startsWith('id: '))?.slice(4),
        ...JSON.parse(lines.find(line => line.startsWith('data: ')).slice(6)) };
    }
  }
  assert.equal(buffer, '');
}
export async function until(feed, predicate) {
  for (;;) {
    const { done, value } = await feed.next();
    assert.equal(done, false, 'stream ended before requested state');
    if (predicate(value)) return value;
    assert.equal(value.status, 'running', 'premature terminal');
  }
}
export async function terminal(actor, id, status = 'completed', last) {
  const feed = stream(await actor.raw(`/conversations/${id}/events`, 'GET', undefined, last ? { 'last-event-id': last } : {}));
  const end = await until(feed, snap => snap.status !== 'running');
  assert.equal(end.status, status);
  assert.equal((await feed.next()).done, true);
  return end;
}
