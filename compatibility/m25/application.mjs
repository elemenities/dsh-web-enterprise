import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Chat } from './chat.mjs';
import { Identity } from './identity.mjs';
import { oidc } from './oidc.mjs';
import { base, capabilities, checked, empty, Failure, id, listing, localLogin, requireThat, send, update } from './contract.mjs';

const files = new Map([['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]]);
const resources = new Map([
  ['GET history', 'history'], ['GET events', 'events'], ['POST messages', 'send'], ['POST cancel', 'cancel'],
  ['PATCH ', 'update'], ['DELETE ', 'delete'],
]);
const redirect = (res, url) => { res.writeHead(303, { location: url }); res.end(); };
function reply(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'json_required');
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    requireThat(length <= 16384, 413, 'too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Failure(400, 'invalid_json'); }
}

// One bounded, replace-only snapshot. Reconnect replays the authorized native
// history, not a buffer selected by a client-supplied worker ID. A stalled
// reader gets disconnected rather than an unbounded queue of stale frames.
export async function publish(res, resource, current) {
  const frame = `id: ${resource}:${current.cursor}\ndata: ${JSON.stringify(current)}\n\n`;
  if (res.write(frame)) return true;
  const signal = AbortSignal.timeout(1000);
  try { await once(res, 'drain', { signal }); }
  catch (error) {
    res.destroy();
    if (!signal.aborted) throw error;
    return false;
  }
  return true;
}

async function events(chat, who, resource, req, res) {
  const last = req.headers['last-event-id'];
  const parts = last?.split(':');
  if (parts) requireThat(parts.length === 2 && parts[0] === resource && /^\d+$/.test(parts[1]), 409, 'stale_cursor');
  const run = chat.live(resource);
  const first = await chat.snapshot(who, resource, 'events', run);
  if (parts) requireThat(Number(parts[1]) <= first.cursor, 409, 'stale_cursor');
  res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
  let current = first;
  let version;
  while (!res.destroyed) {
    try { chat.catalog.resource(who(), 'events', resource); }
    catch { res.end('data: {"status":"denied"}\n\n'); return; }
    if (current) {
      if (!await publish(res, resource, current)) return;
      if (current.status !== 'running') { res.end(); return; }
      version = `${current.attempt}:${current.cursor}:${current.revision}:${current.status}`;
      current = null;
    }
    await delay(50);
    if (run.ending) await run.ending;
    if (run.view.version !== version) current = run.view.snapshot();
  }
}

// Cordis plugin lifecycle. This HTTPS control plane runs only on loopback,
// never inside a worker or alongside the old carrier on the same listener.
export async function apply(ctx, config) {
  const { path, tls, provider, secret, directory, supervisor, local, now, ready } = config;
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS audit (
    at INTEGER NOT NULL, request TEXT NOT NULL, tenant TEXT, actor TEXT, resource TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL
  ) STRICT`);
  const insert = db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?,?)');
  function audit(requestId, row, action, outcome) {
    insert.run(Date.now(), requestId, row?.tenant ?? null, row?.owner ?? null, row?.id ?? null, action, outcome);
  }
  const chat = new Chat({ db, path, supervisor, audit });
  let origin, identity, streams = 0;
  const server = createServer({ ...tls, requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const requestId = randomUUID();
    let operation = 'unknown', actor, resource;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      requireThat(identity && req.headers.host === new URL(origin).host && /^\/(?!\/)/.test(req.url) && !req.url.includes('\\'), 400, 'invalid_target');
      const url = new URL(req.url, origin);
      requireThat(url.origin === origin && url.pathname === req.url.split('?')[0], 400, 'invalid_target');
      const path = url.pathname;
      if (req.method === 'GET' && files.has(path)) {
        const [file, type] = files.get(path);
        res.setHeader('content-type', `${type}; charset=utf-8`);
        res.end(readFileSync(new URL('./public/' + file, import.meta.url)));
        return;
      }
      requireThat(path.startsWith(base + '/'), 404, 'not_found');
      const route = path.slice(base.length);
      if (req.method === 'GET' && route === '/callback') {
        operation = 'callback';
        await identity.callback(req, res, url);
        audit(requestId, null, operation, 'ok');
        return redirect(res, '/');
      }
      requireThat(!req.headers.origin || req.headers.origin === origin);
      const query = Object.fromEntries(url.searchParams);
      requireThat(Object.keys(query).length === url.searchParams.size, 400, 'invalid_query');
      if (route !== '/conversations' || req.method !== 'GET') checked(empty, query);
      if (req.method === 'GET' && route === '/login') {
        operation = 'login';
        return redirect(res, await identity.begin(res));
      }
      if (req.method === 'POST' && route === '/local') {
        operation = 'local';
        await identity.password(req, res, checked(localLogin, await body(req)));
        audit(requestId, null, operation, 'ok');
        return reply(res, {});
      }
      const write = req.method !== 'GET';
      const who = () => identity.authenticate(req, write);
      const principal = who();
      actor = { tenant: principal.tenant, owner: principal.user };
      const input = write ? await body(req) : undefined;
      if (write) who();
      let value;
      if (route === '/me' && !write) {
        operation = 'me';
        value = { name: principal.name, csrf: principal.csrf };
      } else if (route === '/logout' && req.method === 'POST') {
        operation = 'logout';
        checked(empty, input);
        identity.logout(req, res);
      } else if (route === '/capabilities' && !write) {
        operation = 'capabilities';
        value = capabilities(principal);
      } else if (route === '/models' && !write) {
        operation = 'models';
        value = { models: capabilities(principal).models };
      } else if (route === '/conversations' && !write) {
        operation = query.q ? 'search' : 'list';
        value = chat.catalog.list(principal, checked(listing, query));
      } else if (route === '/conversations' && req.method === 'POST') {
        operation = 'create';
        value = await chat.send(who, null, checked(send, input), requestId);
        resource = value.id;
      } else {
        const match = /^\/conversations\/([^/]+)(?:\/(history|events|messages|cancel))?$/.exec(route);
        requireThat(match, 404, 'not_found');
        resource = checked(id, match[1]);
        const op = resources.get(`${req.method} ${match[2] ?? ''}`);
        requireThat(op, 405, 'not_allowed');
        operation = op;
        if (op === 'events') {
          chat.catalog.resource(principal, op, resource);
          requireThat(streams < 12, 429, 'busy');
          streams++;
          try {
            audit(requestId, { ...actor, id: resource }, 'events', 'admitted');
            return await events(chat, who, resource, req, res);
          } finally { streams--; }
        }
        if (op === 'history') value = await chat.snapshot(who, resource);
        if (op === 'send') value = await chat.send(who, resource, checked(send, input), requestId);
        if (op === 'cancel') { checked(empty, input); await chat.cancel(who, resource); }
        if (op === 'update') {
          const patch = checked(update, input);
          operation = patch.title ? 'rename' : 'archive';
          chat.catalog.change(principal, resource, patch);
        }
        if (op === 'delete') { checked(empty, input); chat.catalog.change(principal, resource, { deleted: true }); }
      }
      if (operation !== 'logout') who();
      audit(requestId, { ...actor, id: resource }, operation, 'ok');
      reply(res, value ?? {});
    } catch (error) {
      const fault = error instanceof Failure ? error : new Failure(503, 'unavailable');
      try { audit(requestId, { ...actor, id: resource }, operation, fault.code); }
      catch { res.destroy(); return; }
      if (res.headersSent) { res.destroy(); return; }
      reply(res, { version: 1, code: fault.code, requestId }, fault.status);
    }
  });
  server.maxConnections = 40;
  server.on('upgrade', (_req, socket) => socket.destroy());
  ctx.effect(() => async () => {
    identity?.close();
    server.close();
    server.closeAllConnections();
    await chat.close();
    db.close();
  }, 'private-chat.shutdown');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `https://127.0.0.1:${server.address().port}`;
  provider.origin = origin;
  const client = oidc({ issuer: provider.issuer, origin, secret });
  identity = new Identity({ db, origin, client, directory, local, now });
  ready({ origin, chat, db });
}
