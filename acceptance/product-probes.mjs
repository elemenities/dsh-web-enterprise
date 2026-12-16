import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';

// The PID belongs to our direct dsh child. Count actual listening sockets,
// not just the number of URLs or webServer rows reported at startup.
export async function probe(origin, pid) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const sockets = execFileSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
    { encoding: 'utf8', timeout: 5000 });
  assert.deepEqual(sockets.split('\n').filter(line => line.startsWith('n')), [`n${new URL(origin).host}`]);

  const targets = ['GET /', 'GET /login', 'GET /plugins/client.js', 'GET /api', 'GET /api/auth/session',
    'GET /api/v1/me', 'GET /api/v1/capabilities', 'GET /api/v1/conversations', 'GET /api/session.export',
    'GET /oauth/callback', 'GET /mcp/oauth/callback', 'GET /api/remote.mux', 'POST /api/auth/login',
    'POST /api/session/uploadBinary', 'POST /api/v1/conversations'];
  for (const target of targets) {
    const [method, path] = target.split(' ');
    const response = await fetch(origin + path, { method, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 403, target);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(await response.text(), 'forbidden');
  }
  // rc.1 destroys connections for unregistered upgrade routes; a normal HTTP
  // 403 would not prove the independent upgrade path is unavailable.
  await new Promise((resolve, reject) => {
    const req = request(origin + '/api/remote.mux', { signal: AbortSignal.timeout(5000), headers: {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } });
    req.once('upgrade', (_, socket) => { socket.destroy(); reject(new Error('unexpected upgrade')); });
    req.once('response', res => { res.resume(); reject(new Error('unexpected upgrade response')); });
    req.once('error', error => error.code === 'ECONNRESET' ? resolve() : reject(error));
    req.end();
  });
}
