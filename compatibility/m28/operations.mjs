import { requireThat } from '../m25/contract.mjs';

// One supervisor and one active controller. No deferred jobs: excess work
// is rejected before reserving native storage or accepting a turn.
export class Operations {
  #windows = new Map();
  #usage = new Map();
  constructor(management) {
    this.management = management;
    const { db } = management;
    // Last 512 events per tenant, plus a separate unauthenticated bucket.
    // Even accidental direct writes cannot edit or delete retained events.
    db.exec(`CREATE INDEX IF NOT EXISTS audit_tenant ON audit(tenant);
      CREATE TRIGGER IF NOT EXISTS audit_immutable BEFORE UPDATE ON audit
        BEGIN SELECT raise(ABORT,'immutable audit'); END;
      CREATE TRIGGER IF NOT EXISTS audit_retained BEFORE DELETE ON audit
        WHEN OLD.rowid IN (SELECT rowid FROM audit WHERE tenant IS OLD.tenant ORDER BY rowid DESC LIMIT 512)
        BEGIN SELECT raise(ABORT,'retained audit'); END;
      CREATE TRIGGER IF NOT EXISTS audit_trim AFTER INSERT ON audit
        BEGIN DELETE FROM audit WHERE tenant IS NEW.tenant AND rowid <=
          (SELECT rowid FROM audit WHERE tenant IS NEW.tenant ORDER BY rowid DESC LIMIT 1 OFFSET 512); END;`);
  }
  admit(p) {
    const now = this.management.now();
    let window = this.#windows.get(p.user);
    if (!window || window.until <= now) {
      window = { until: now + 60_000, used: 0 };
      this.#windows.set(p.user, window);
    }
    requireThat(++window.used <= this.management.config.requestLimit, 429, 'request_limit');
  }
  reserve(tenant, kind) {
    const used = this.#usage.get(tenant) ?? { workers: 0, turns: 0 };
    const worker = kind !== 'turn';
    const turn = kind !== 'worker';
    if (worker) requireThat(used.workers < this.management.config.workerLimit, 429, 'worker_limit');
    if (turn) requireThat(used.turns < this.management.read(tenant).policy.turnLimit, 429, 'turn_limit');
    if (worker) used.workers++;
    if (turn) used.turns++;
    this.#usage.set(tenant, used);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (worker) used.workers--;
      if (turn) used.turns--;
    };
  }
  health(p) {
    requireThat(p.grants.has('operations.read'));
    this.management.read(p.tenant);
    const usage = this.#usage.get(p.tenant);
    return { ready: true, workers: usage?.workers ?? 0, turns: usage?.turns ?? 0, queued: 0, tokens: null };
  }
  audit(p) {
    requireThat(p.grants.has('audit.read'));
    return { items: this.management.db.prepare(`SELECT at,request,tenant,actor,resource,action,outcome FROM audit
      WHERE tenant=? ORDER BY rowid DESC LIMIT 100`).all(p.tenant) };
  }
}
