import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Chat } from './chat.mjs';
import { Identity } from './identity.mjs';
import { Rooms } from '../m27/rooms.mjs';
import { Management } from '../m28/management.mjs';
import { Operations } from '../m28/operations.mjs';
import { oidc } from './oidc.mjs';
import { answer, base, capabilities, checked, empty, Failure, id, listing, localLogin, membership,
  projectChange, projectGrants, projectName, requireThat, send, update, upload } from './contract.mjs';

const files = new Map([['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/projects.js', ['projects.js', 'text/javascript']], ['/temporary.js', ['temporary.js', 'text/javascript']],
  ['/admin.js', ['admin.js', 'text/javascript']], ['/admin.css', ['admin.css', 'text/css']],
  ['/contributions.js', ['contributions.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]]);
const temporaryMessage = send.omit({ project: true });
const resources = new Map([
  ['GET history', 'history'], ['GET events', 'events'], ['POST messages', 'send'], ['POST cancel', 'cancel'],
  ['PATCH ', 'update'], ['DELETE ', 'delete'], ['POST answer', 'answer'],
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
  const initial = chat.catalog.resource(who(), 'events', resource);
  const writer = initial.owner === who().user;
  const run = chat.live(resource);
  const first = await chat.snapshot(who, resource, 'events', run);
  if (parts) requireThat(Number(parts[1]) <= first.cursor, 409, 'stale_cursor');
  res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
  let current = first;
  let version;
  while (!res.destroyed) {
    try { requireThat(chat.catalog.resource(who(), 'events', resource).revision === initial.revision); }
    catch { res.end('data: {"status":"denied"}\n\n'); return; }
    if (current) {
      if (!await publish(res, resource, current)) return;
      if (current.status !== 'running') { res.end(); return; }
      version = `${current.attempt}:${current.cursor}:${current.revision}:${current.status}`;
      current = null;
    }
    await delay(50);
    if (run.ending) await run.ending;
    if (run.view.version !== version) current = run.view.snapshot(writer);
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
  const management = config.management && new Management(db, config.management, now);
  const operations = management && new Operations(management);
  directory.management = management;
  const chat = new Chat({ db, path, supervisor, audit, timeoutMs: config.timeoutMs, operations });
  const { projects } = chat;
  const rooms = new Rooms({ policy: config.temporary, identities: supervisor.identities, audit, operations });
  let origin, identity, ingress, streams = 0;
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
      const who = () => {
        const current = identity.authenticate(req, write);
        if (!config.extended) {
          for (const grant of [...projectGrants, 'agent', 'tool:note']) current.grants.delete(grant);
        }
        return current;
      };
      const principal = who();
      actor = { tenant: principal.tenant, owner: principal.user };
      const cleanup = req.method === 'POST' && (route === '/logout' || /^\/conversations\/[^/]+\/cancel$/.test(route)) ||
        req.method === 'DELETE' && /^\/temporary\/[^/]+$/.test(route);
      if (operations && !cleanup) {
        operations.admit(principal);
        if (write) audit(requestId, actor, 'write', 'admitted');
      }
      // No prompt body is parsed on the temporary path until the caller
      // has a live, attested worker. Admission accepts an empty object only.
      const temp = config.temporary && /^\/temporary(?:\/([^/]+)(?:\/(messages|events))?)?$/.exec(route);
      if (temp) {
        operation = 'temporary';
        const target = temp[1] && checked(id, temp[1]);
        if (target) rooms.get(principal, target);
        resource = target;
      }
      const input = write ? await body(req) : undefined;
      if (write) who();
      let value;
      if (route === '/me' && !write) {
        operation = 'me';
        value = { name: principal.name, csrf: principal.csrf,
          ...(principal.grants.has('project.list') && { member: principal.user }) };
      } else if (route === '/logout' && req.method === 'POST') {
        operation = 'logout';
        checked(empty, input);
        identity.logout(req, res);
        await rooms.logout(principal);
      } else if (route === '/capabilities' && !write) {
        operation = 'capabilities';
        value = capabilities(principal, rooms.available);
        if (management) Object.assign(value, management.capabilities(principal));
      } else if (management && route === '/preferences' && (!write || req.method === 'POST')) {
        operation = write ? 'preferences.change' : 'preferences.read';
        value = management.preferences(principal, input);
      } else if (management && route.startsWith('/admin/')) {
        operation = 'admin';
        if (route === '/admin/policy' && !write) {
          operation = 'policy.read';
          value = management.policy(principal);
        } else if (route === '/admin/preview' && req.method === 'POST') {
          operation = 'policy.preview';
          value = management.preview(principal, input);
          for (const item of value.access) {
            const grants = directory.preview(principal.tenant, item.subject, item.grants);
            if (!config.extended) {
              for (const grant of [...projectGrants, 'agent', 'tool:note']) grants.delete(grant);
            }
            item.grants = [...grants].sort();
            const rights = capabilities({ grants }, rooms.available);
            item.features = ['personalChat', 'personalAgent', 'projects', 'temporaryChat'].filter(key => rights[key]);
          }
        } else if (route === '/admin/apply' && req.method === 'POST') {
          operation = 'policy.apply';
          value = management.apply(who(), input, (action, version) => {
            audit(requestId, { ...actor, id: `revision:${version}` }, action, 'ok');
          });
          return reply(res, value);
        } else if (route === '/admin/audit' && !write) {
          operation = 'audit.read';
          value = operations.audit(principal);
        } else if (route === '/admin/health' && !write) {
          operation = 'health.read';
          value = operations.health(principal);
        } else throw new Failure(404, 'not_found');
      } else if (route === '/models' && !write) {
        operation = 'models';
        value = { models: capabilities(principal, rooms.available).models };
      } else if (temp) {
        if (!resource && !write) {
          operation = 'temporary.rejoin';
          value = rooms.describe(principal);
          resource = value.id;
        } else if (!resource && req.method === 'POST') {
          operation = 'temporary.open';
          checked(empty, input);
          value = await rooms.open(who);
          resource = value.id;
        } else if (temp[2] === 'messages' && req.method === 'POST') {
          operation = 'temporary.send';
          const message = checked(temporaryMessage, input);
          requireThat(message.mode === 'chat', 403, 'denied');
          await rooms.send(who, resource, message);
        } else if (temp[2] === 'events' && !write) {
          operation = 'temporary.events';
          requireThat(streams < 12, 429, 'busy');
          streams++;
          try {
            audit(requestId, { ...actor, id: resource }, operation, 'admitted');
            return await rooms.events(who, resource, req.headers['last-event-id'], res, publish);
          } finally { streams--; }
        } else if (resource && !temp[2] && req.method === 'DELETE') {
          operation = 'temporary.stop';
          checked(empty, input);
          await rooms.stop(who(), resource);
        } else throw new Failure(405, 'not_allowed');
      } else if (config.extended && (route === '/projects' || route.startsWith('/projects/'))) {
        const parts = /^\/projects(?:\/([^/]+)(?:\/(members|files)(?:\/([^/]+))?)?)?$/.exec(route);
        requireThat(parts, 404, 'not_found');
        const project = parts[1] && checked(id, parts[1]);
        const file = parts[3] && checked(id, parts[3]);
        resource = project;
        if (!project && !write) {
          operation = 'project.list';
          value = { items: projects.list(principal) };
        } else if (!project && req.method === 'POST') {
          operation = 'project.create';
          value = await projects.create(who, checked(projectName, input));
          resource = value.id;
        } else if (project && !parts[2] && req.method === 'PATCH') {
          const patch = checked(projectChange, input);
          operation = patch.unregister ? 'project.unregister' : patch.name ? 'project.rename' : 'project.archive';
          await projects.change(who, project, patch);
        } else if (parts[2] === 'members' && !file && !write) {
          operation = 'member.list';
          value = { items: projects.members(principal, project) };
        } else if (parts[2] === 'members' && !file && req.method === 'POST') {
          const assignment = checked(membership, input);
          operation = assignment.active ? 'member.add' : 'member.remove';
          projects.membership(principal, project, assignment);
        } else if (parts[2] === 'files' && !write) {
          operation = file ? 'file.read' : 'file.list';
          value = file ? projects.files.read(principal, project, file) : { items: projects.files.list(principal, project) };
        } else if (parts[2] === 'files' && !file && req.method === 'POST') {
          operation = 'file.upload';
          value = projects.files.put(principal, project, checked(upload, input));
        } else if (parts[2] === 'files' && file && req.method === 'DELETE') {
          operation = 'file.delete';
          checked(empty, input);
          value = projects.files.remove(principal, project, file);
        } else throw new Failure(405, 'not_allowed');
      } else if (route === '/conversations' && !write) {
        operation = query.q ? 'search' : 'list';
        value = chat.catalog.list(principal, checked(listing, query));
      } else if (route === '/conversations' && req.method === 'POST') {
        operation = 'create';
        value = await chat.send(who, null, checked(send, input), requestId);
        resource = value.id;
      } else {
        const match = /^\/conversations\/([^/]+)(?:\/(history|events|messages|cancel|answer))?$/.exec(route);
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
        if (op === 'answer') {
          const decision = checked(answer, input);
          operation = decision.kind === 'approval' ? `approval.${decision.value}` : 'question.answer';
          await chat.answer(who, resource, decision);
        }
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
      catch {
        if (res.headersSent) res.destroy();
        else reply(res, { version: 1, code: 'unavailable', requestId }, 503);
        return;
      }
      if (res.headersSent) { res.destroy(); return; }
      reply(res, { version: 1, code: fault.code, requestId }, fault.status);
    }
  });
  server.maxConnections = 40;
  server.on('upgrade', (_req, socket) => socket.destroy());
  ctx.effect(() => async () => {
    identity?.close();
    ingress?.close();
    server.close();
    server.closeAllConnections();
    await rooms.close();
    await chat.close();
    db.close();
  }, 'private-chat.shutdown');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const backend = `https://127.0.0.1:${server.address().port}`;
  ingress = await config.ingress?.(backend);
  origin = ingress?.origin ?? backend;
  provider.origin = origin;
  const client = oidc({ issuer: provider.issuer, origin, secret });
  identity = new Identity({ db, origin, client, directory, local, now });
  ready({ origin, chat, db, rooms });
}
