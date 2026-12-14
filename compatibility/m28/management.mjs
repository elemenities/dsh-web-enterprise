import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checked, requireThat } from '../m25/contract.mjs';
import { available, effective, templates, validatePolicy } from './policy.mjs';

const revision = z.number().int().positive();
const preview = z.union([z.strictObject({ revision, policy: z.unknown() }), z.strictObject({ revision, rollback: z.literal(true) })]);
const approval = z.strictObject({ revision, ticket: z.uuid(), confirm: z.literal(true) });
const preference = z.strictObject({ theme: z.enum(['system', 'light', 'dark']), simple: z.boolean() });
const missing = () => requireThat(false, 503, 'policy_unavailable');

// The operator roster is outside the editable policy. Neither subjects nor
// tenant IDs are selected by the browser. All reads use the authenticated scope.
export class Management {
  #tickets = new Map();
  constructor(db, config, now = Date.now) {
    this.db = db;
    this.config = config;
    this.now = now;
    const initialized = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tenant_policy'").get();
    db.exec(`CREATE TABLE IF NOT EXISTS tenant_policy (
      tenant TEXT PRIMARY KEY, revision INTEGER NOT NULL, policy TEXT NOT NULL, previous TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS preferences (
      tenant TEXT NOT NULL, user TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(tenant,user)
    ) STRICT;`);
    for (const [tenant, entry] of config.tenants) {
      const policy = validatePolicy(entry.policy, entry.subjects);
      requireThat(!entry.subjects.some(s => entry.operators.has(s)));
      if (!initialized) db.prepare('INSERT INTO tenant_policy VALUES (?,1,?,NULL)').run(tenant, JSON.stringify(policy));
      this.read(tenant);
    }
  }
  read(tenant) {
    const entry = this.config.tenants.get(tenant);
    const row = this.db.prepare('SELECT * FROM tenant_policy WHERE tenant=?').get(tenant);
    if (!entry || !row) missing();
    const policy = validatePolicy(JSON.parse(row.policy), entry.subjects);
    return { revision: row.revision, policy, previous: row.previous, subjects: entry.subjects };
  }
  resolve(item) {
    const { issuer, subject, tenant } = item;
    requireThat(issuer === this.config.issuer);
    const entry = this.config.tenants.get(tenant);
    requireThat(entry);
    const duties = entry.operators.get(subject);
    if (duties) {
      requireThat(item.group === 'admins' && item.adminApproved);
      return { ...item, duties, grants: [], persistent: false, temporary: false };
    }
    const { policy, revision, subjects } = this.read(tenant);
    requireThat(item.group === 'employees' && subjects.includes(subject));
    return { ...item, grants: effective(policy, subject), revision: `${item.revision}:${revision}` };
  }
  capabilities(p) {
    return { administration: p.grants.has('role.manage'), audit: p.grants.has('audit.read'),
      operations: p.grants.has('operations.read'), preferences: this.preferences(p) };
  }
  preferences(p, input) {
    if (input !== undefined) {
      const value = checked(preference, input);
      this.db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?,?)').run(p.tenant, p.user, JSON.stringify(value));
      return value;
    }
    const row = this.db.prepare('SELECT value FROM preferences WHERE tenant=? AND user=?').get(p.tenant, p.user);
    return row ? checked(preference, JSON.parse(row.value)) : { theme: 'system', simple: false };
  }
  policy(p) {
    requireThat(p.grants.has('role.manage'));
    const { revision, policy, previous, subjects } = this.read(p.tenant);
    return { revision, policy, subjects, available, templates, canRollback: !!previous };
  }
  preview(p, input) {
    requireThat(p.grants.has('role.manage'));
    const change = checked(preview, input);
    const { revision, previous, subjects } = this.read(p.tenant);
    requireThat(revision === change.revision && (!change.rollback || previous), 409, 'stale_policy');
    const policy = validatePolicy(change.rollback ? JSON.parse(previous).policy : change.policy, subjects);
    const ticket = randomUUID();
    const now = this.now();
    for (const [key, value] of this.#tickets) if (value.expires <= now) this.#tickets.delete(key);
    requireThat(this.#tickets.size < 128 || this.#tickets.has(p.csrf), 429, 'busy');
    this.#tickets.set(p.csrf, { ticket, tenant: p.tenant, revision, policy, rollback: !!change.rollback, expires: now + 60_000 });
    return { ticket, access: subjects.map(subject => ({ subject, grants: effective(policy, subject) })) };
  }
  apply(p, input, record) {
    requireThat(p.grants.has('role.manage'));
    const { ticket, revision } = checked(approval, input);
    const draft = this.#tickets.get(p.csrf);
    const now = this.now();
    requireThat(draft?.ticket === ticket && draft.tenant === p.tenant && draft.revision === revision && draft.expires > now,
      409, 'stale_preview');
    this.#tickets.delete(p.csrf);
    requireThat(now >= p.signedAt && now - p.signedAt < 60_000, 409, 'reauthenticate');
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.read(p.tenant);
      requireThat(current.revision === revision, 409, 'stale_policy');
      const prefs = db.prepare('SELECT user,value FROM preferences WHERE tenant=?').all(p.tenant);
      if (draft.rollback) {
        const saved = JSON.parse(current.previous);
        db.prepare('DELETE FROM preferences WHERE tenant=?').run(p.tenant);
        const restore = db.prepare('INSERT INTO preferences VALUES (?,?,?)');
        for (const row of saved.prefs) restore.run(p.tenant, row.user, JSON.stringify(checked(preference, JSON.parse(row.value))));
      }
      const updated = db.prepare('UPDATE tenant_policy SET revision=revision+1, policy=?, previous=? WHERE tenant=? AND revision=?')
        .run(JSON.stringify(draft.policy), JSON.stringify({ policy: current.policy, prefs }), p.tenant, revision);
      requireThat(updated.changes === 1, 409, 'stale_policy');
      record(draft.rollback ? 'policy.rollback' : 'policy.apply', revision + 1);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return this.policy(p);
  }
}
