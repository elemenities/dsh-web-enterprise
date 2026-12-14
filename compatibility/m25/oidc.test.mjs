// M25.A OIDC client tests against the disposable local issuer.
// Requires M25_KEY / M25_CERT (disposable loopback cert from the operator).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, before, after } from 'node:test';
import { setDefaultResultOrder } from 'node:dns';
import { oidc } from './oidc.mjs';
import { startIssuer } from './issuer.mjs';

setDefaultResultOrder('ipv4first');

const tls = {
  key: readFileSync(process.env.M25_KEY),
  cert: readFileSync(process.env.M25_CERT),
};
const secret = randomBytes(32).toString('hex');
let provider;
let appOrigin;

before(async () => {
  provider = await startIssuer({ origin: 'https://127.0.0.1:45454', secret, tls });
  appOrigin = provider.origin;
});

after(async () => {
  await provider?.close();
});

const client = () => oidc({ issuer: provider.issuer, origin: appOrigin, secret });
const failure = pattern => error => pattern.test(error.cause?.message ?? error.message);

// Drive the full flow manually against the disposable issuer.
async function runFlow({ fixture = 'alice' } = {}) {
  const c = client();
  const { url, transaction } = await c.begin();
  const authUrl = new URL(url);
  assert.equal(authUrl.origin, provider.issuer);
  assert.equal(authUrl.pathname, '/authorize');
  assert.equal(authUrl.searchParams.get('client_id'), 'm25');
  assert.equal(authUrl.searchParams.get('response_type'), 'code');
  assert.equal(authUrl.searchParams.get('scope'), 'openid');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('redirect_uri'), `${appOrigin}/api/v1/callback`);
  if (fixture) authUrl.searchParams.set('fixture', fixture);
  const authRes = await fetch(authUrl, { redirect: 'manual' });
  assert.equal(authRes.status, 302, 'authorize must redirect');
  const location = authRes.headers.get('location');
  assert.ok(location, 'redirect location present');
  const callback = new URL(location);
  return { callback, transaction };
}

test('begin returns authorization URL and opaque transaction', async () => {
  const c = client();
  const { url, transaction } = await c.begin();
  const u = new URL(url);
  assert.equal(u.origin, provider.issuer);
  assert.equal(u.pathname, '/authorize');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('scope'), 'openid');
  assert.equal(u.searchParams.get('state'), transaction.state);
  assert.equal(u.searchParams.get('nonce'), transaction.nonce);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('redirect_uri'), `${appOrigin}/api/v1/callback`);
  assert.ok(transaction.verifier && transaction.state && transaction.nonce);
  assert.equal(typeof url, 'string');
});

test('happy path: alice signs in and returns issuer, subject, groups', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  const result = await client().finish(callback, transaction);
  assert.deepEqual(result, {
    issuer: provider.issuer,
    subject: 'alice',
    groups: ['employees'],
  });
});

test('happy path: admin groups pass through verbatim', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'admin' });
  const result = await client().finish(callback, transaction);
  assert.deepEqual(result.groups, ['admins']);
  assert.equal(result.subject, 'admin');
});

test('bad state is rejected', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  callback.searchParams.set('state', 'tampered');
  await assert.rejects(() => client().finish(callback, transaction), failure(/state/i));
});

test('missing state is rejected', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  callback.searchParams.delete('state');
  await assert.rejects(() => client().finish(callback, transaction), failure(/state/i));
});

test('wrong PKCE verifier is rejected', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  await assert.rejects(() => client().finish(callback, { ...transaction, verifier: 'x'.repeat(43) }),
    { error: 'invalid_grant' });
});

test('error response in callback is rejected', async () => {
  const { transaction } = await runFlow({ fixture: 'alice' });
  const denied = new URL(`${appOrigin}/api/v1/callback`);
  denied.searchParams.set('error', 'access_denied');
  denied.searchParams.set('state', transaction.state);
  await assert.rejects(() => client().finish(denied, transaction), /origin|path|callback|error/i);
});

for (const [fault, reason] of Object.entries({
  nonce: /nonce/i, issuer: /issuer/i, audience: /audience/i, expired: /expiration/i,
  signature: /signature/i, groups: /groups/i,
})) {
  test(`invalid ${fault} is rejected`, async () => {
    provider.fault = fault;
    try {
      const { callback, transaction } = await runFlow();
      await assert.rejects(client().finish(callback, transaction), failure(reason));
    } finally { provider.fault = null; }
  });
}

test('callback on wrong origin is rejected before any network use', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  const foreign = new URL(callback);
  foreign.hostname = 'evil.example';
  await assert.rejects(() => client().finish(foreign, transaction), /origin|path|callback/i);
});

test('callback on wrong path is rejected', async () => {
  const { callback, transaction } = await runFlow({ fixture: 'alice' });
  const wrongPath = new URL(callback);
  wrongPath.pathname = '/api/v1/other';
  await assert.rejects(() => client().finish(wrongPath, transaction), /origin|path|callback/i);
});

test('finish requires a URL instance', async () => {
  const { transaction } = await runFlow({ fixture: 'alice' });
  await assert.rejects(() => client().finish('https://127.0.0.1:45454/api/v1/callback', transaction),
    /URL/i);
});

test('oidc rejects non-HTTPS or malformed origins', () => {
  assert.throws(() => oidc({ issuer: 'http://localhost:1', origin: appOrigin, secret }), /HTTPS/i);
  assert.throws(() => oidc({ issuer: provider.issuer, origin: 'https://x.example/path', secret }), /origin/i);
  assert.throws(() => oidc({ issuer: provider.issuer, origin: appOrigin, secret: '' }), /secret/i);
});
