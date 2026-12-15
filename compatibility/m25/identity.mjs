import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Failure, projectGrants, requireThat } from './contract.mjs';

const opaque = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest();
const cookie = (name, value, seconds) => `__Host-${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
const keyOf = (issuer, subject) => JSON.stringify([issuer, subject]);
const allowed = new Set(['chat', 'model:local', 'create', 'read', 'search', 'send', 'update', 'delete']);

function readCookie(req, name) {
  const fields = (req.headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(`__Host-${name}=`));
  return fields.length === 1 ? fields[0].split('=')[1] : '';
}

// Policy changes replace an assignment and invalidate existing sessions. Only
// the operator's explicit issuer+subject map can supply the tenant and grants.
export class Directory {
  #entries = new Map();
  #available = true;
  constructor(entries) {
    for (const entry of entries) {
      const key = keyOf(entry.issuer, entry.subject);
      requireThat(!this.#entries.has(key) && entry.issuer && entry.subject && entry.tenant &&
        (entry.issuer === 'local' ? entry.group === 'local' : ['employees', 'admins'].includes(entry.group)));
      this.#entries.set(key, { ...structuredClone(entry), revision: 1 });
    }
  }
  change(issuer, subject, changes) {
    const item = this.#entries.get(keyOf(issuer, subject));
    requireThat(item);
    Object.assign(item, structuredClone(changes));
    item.revision++;
  }
  set available(value) { this.#available = value; }
  configuration() { return structuredClone([...this.#entries.values()]); }
  resolve({ issuer, subject, groups }, revision) {
    requireThat(this.#available, 503, 'policy_unavailable');
    const entry = this.#entries.get(keyOf(issuer, subject));
    requireThat(entry && !entry.disabled);
    const item = this.management ? this.management.resolve(entry) : entry;
    requireThat((!revision || item.revision === revision) &&
      Array.isArray(groups) && groups.includes(item.group) && !groups.includes('suspended') &&
      !(groups.includes('admins') && groups.includes('employees')));
    return { revision: item.revision, tenant: item.tenant, name: item.name, grants: this.#grants(item) };
  }
  preview(tenant, subject, grants) {
    const item = this.#entries.get(keyOf(this.management.config.issuer, subject));
    if (!item || item.tenant !== tenant || item.disabled || item.group !== 'employees') return new Set();
    return this.#grants({ ...item, grants });
  }
  #grants(item) {
    const grants = new Set(this.management && item.group === 'admins' ? item.duties : undefined);
    if (item.group !== 'admins' && item.environmentEnabled && item.nativeChat && item.temporary &&
        item.grants.includes('temporary') && !item.denied?.includes('temporary')) {
      grants.add('temporary');
      if (item.grants.includes('model:local') && !item.denied?.includes('model:local')) grants.add('model:local');
    }
    if (item.group !== 'admins' && item.environmentEnabled && item.persistent) {
      for (const grant of item.grants) {
        if (item.denied?.includes(grant)) continue;
        if (projectGrants.includes(grant) && !item.managedProjects) continue;
        if (['chat', 'project.chat'].includes(grant) && !item.nativeChat) continue;
        if (['agent', 'project.agent', 'tool:note'].includes(grant)) {
          if (item.nativeStandard) grants.add(grant);
        } else if (allowed.has(grant) || (item.managedProjects && projectGrants.includes(grant))) {
          grants.add(grant);
        }
      }
    }
    requireThat(item.group !== 'admins' || item.adminApproved === true);
    return grants;
  }
}

export class Identity {
  #sessions = new Map();
  #pending = new Map();
  constructor({ db, origin, client, directory, local, now = Date.now }) {
    Object.assign(this, { db, origin, client, directory, local, now });
    db.exec(`CREATE TABLE IF NOT EXISTS principals (
      issuer TEXT NOT NULL, subject TEXT NOT NULL, tenant TEXT NOT NULL, user TEXT NOT NULL UNIQUE,
      PRIMARY KEY(issuer,subject)) STRICT`);
  }
  #prune() {
    const now = this.now();
    for (const table of [this.#pending, this.#sessions]) {
      for (const [key, record] of table) if (record.expires <= now) table.delete(key);
    }
  }
  async begin(res) {
    this.#prune();
    requireThat(this.#pending.size < 64, 429, 'busy');
    const { url, transaction } = await this.client.begin();
    const handle = opaque();
    this.#pending.set(handle, { transaction, expires: this.now() + 120_000 });
    res.setHeader('Set-Cookie', cookie('login', handle, 120));
    return url;
  }
  async callback(req, res, url) {
    const handle = readCookie(req, 'login');
    const pending = this.#pending.get(handle);
    this.#pending.delete(handle);
    requireThat(pending && pending.expires > this.now(), 401, 'invalid_login');
    let identity;
    try { identity = await this.client.finish(url, pending.transaction); }
    catch { throw new Failure(401, 'invalid_login'); }
    this.#issue(req, res, identity);
  }
  async password(req, res, { username, password }) {
    requireThat(this.local && req.headers.origin === this.origin && req.headers['x-login'] === 'local');
    const result = await this.local.login(username, password, req.socket.remoteAddress);
    requireThat(result?.principal, 401, 'invalid_login');
    await this.local.logout(result.token);
    this.#issue(req, res, { issuer: 'local', subject: result.principal.userId, groups: ['local'] });
  }
  #issue(req, res, identity) {
    this.#prune();
    const policy = this.directory.resolve(identity);
    const { issuer, subject } = identity;
    this.db.prepare('INSERT INTO principals VALUES (?,?,?,?) ON CONFLICT(issuer,subject) DO NOTHING')
      .run(issuer, subject, policy.tenant, randomUUID());
    const row = this.db.prepare('SELECT user,tenant FROM principals WHERE issuer=? AND subject=?').get(issuer, subject);
    requireThat(row.tenant === policy.tenant);
    const key = opaque();
    this.#sessions.delete(readCookie(req, 'session'));
    requireThat(this.#sessions.size < 128, 429, 'busy');
    const signedAt = this.now();
    this.#sessions.set(key, { identity, user: row.user, revision: policy.revision, csrf: opaque(), signedAt, expires: signedAt + 900_000 });
    res.setHeader('Set-Cookie', [cookie('login', '', 0), cookie('session', key, 900)]);
  }
  authenticate(req, write = false) {
    const key = readCookie(req, 'session');
    const session = this.#sessions.get(key);
    requireThat(session && session.expires > this.now(), 401, 'signed_out');
    const { identity, user, csrf, revision } = session;
    if (identity.issuer === 'local') {
      const enabled = this.local?.listUsers().some(u => u.userId === identity.subject && !u.disabled);
      if (!enabled) this.#sessions.delete(key);
      requireThat(enabled, 401, 'signed_out');
    }
    const policy = this.directory.resolve(identity, revision);
    requireThat(this.db.prepare('SELECT 1 FROM principals WHERE user=? AND tenant=?').get(user, policy.tenant), 503, 'unavailable');
    if (write) requireThat(req.headers.origin === this.origin && timingSafeEqual(hash(req.headers['x-csrf'] ?? ''), hash(csrf)), 403, 'csrf');
    return { ...policy, user, csrf, signedAt: session.signedAt };
  }
  logout(req, res) {
    this.#sessions.delete(readCookie(req, 'session'));
    res.setHeader('Set-Cookie', cookie('session', '', 0));
  }
  close() { this.#sessions.clear(); this.#pending.clear(); }
}
