import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:https';
import { test } from 'node:test';
import { fetchLocal, prompt, signIn, stream, until } from '../m25/client.mjs';
import { laboratory, tls } from '../m25/lab.mjs';

// Disposable reverse proxy: fixed HTTPS upstream, no external routing,
// forwarded identity, credential logs, response buffering or WS upgrades.
test('same-origin TLS: callback, cookie, CSRF, streaming, cancellation and upstream denial', async t => {
  let backend;
  const lab = await laboratory(t, { async ingress(target) {
    backend = target;
    const server = createServer(tls, (req, res) => {
      if (req.headers.host !== new URL(origin).host || !/^\/(?!\/)/.test(req.url)) {
        res.writeHead(400).end();
        return;
      }
      const headers = {};
      for (const key of ['host', 'origin', 'cookie', 'content-type', 'last-event-id', 'x-csrf']) {
        if (req.headers[key] !== undefined) headers[key] = req.headers[key];
      }
      const upstream = request(target, { method: req.method, path: req.url, headers, ca: tls.cert }, incoming => {
        res.writeHead(incoming.statusCode, incoming.headers);
        incoming.on('error', () => res.destroy());
        incoming.pipe(res);
      });
      res.on('close', () => upstream.destroy());
      upstream.on('error', () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      req.pipe(upstream);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `https://127.0.0.1:${server.address().port}`;
    return { origin, close() { server.close(); server.closeAllConnections(); } };
  } });
  assert.notEqual(lab.origin, backend);
  const actor = await signIn(lab);
  assert.equal((await fetchLocal(backend + '/api/v1/me', { headers: { cookie: actor.cookie } })).status, 400);
  assert.equal((await fetchLocal(lab.origin + '/api/v1/me')).status, 401);
  await actor.api('/conversations', 'POST', prompt('discard'), 403, { origin: backend });
  await actor.api('/conversations', 'POST', prompt('discard'), 403, { 'x-csrf': '' });
  assert.equal(lab.supervisor.size, 0);
  const { id } = await actor.api('/conversations', 'POST', prompt('cancel'));
  const base = `/conversations/${id}`;
  const feed = stream(await actor.raw(base + '/events'));
  await until(feed, s => s.draft === 'reply:');
  await actor.api(base + '/cancel', 'POST', {});
  assert.equal((await until(feed, s => s.status === 'aborted')).draft, '');
  assert.equal((await feed.next()).done, true);
  lab.directory.available = false;
  await actor.api(base + '/history', 'GET', undefined, 503);
});
