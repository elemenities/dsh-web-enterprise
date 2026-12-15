import { randomUUID } from 'node:crypto';
import { FirstSend } from '../m24/first-send.mjs';
import { openBroker } from '../m24/broker.mjs';
import { sandbox } from '../m24/sandbox.mjs';
import { authorize, projectRights, requireThat } from './contract.mjs';
import { Projects } from '../m26/projects.mjs';
import { Catalog } from './catalog.mjs';
import { Projection } from './projection.mjs';

// The privileged supervisor outlives BFF restarts. It resolves only previously
// allocated volumes. A missing store is never replaced with a fresh history.
export class Supervisor {
  #stores = new Map();
  constructor(lifetime, identities) { this.lifetime = lifetime; this.identities = identities; }
  allocate(principal, native, project = null, restored) {
    const uid = this.identities.get(principal.tenant);
    requireThat(uid && this.#stores.size < 64, 429, 'capacity');
    requireThat(!restored || !this.#stores.has(restored.store), 503, 'store_conflict');
    const box = sandbox(this.lifetime, { session: native, uid, managed: !!project, restored });
    this.#stores.set(box.store, { box, owner: principal.user, tenant: principal.tenant, project });
    return box;
  }
  find(principal, row) {
    const entry = this.#stores.get(row.store);
    requireThat(entry && entry.tenant === principal.tenant && (entry.project
      ? entry.project === row.project
      : !row.project && entry.owner === principal.user && entry.box.session === row.native), 503, 'store_unavailable');
    return entry.box;
  }
  get size() { return this.#stores.size; }
}

async function replay(call, row, projection, expected) {
  let offset = 0, identified = 0;
  for (;;) {
    const { events, header } = await call('page', { offset, limit: 64 });
    requireThat(header.id === row.native && header.agentPreset === row.mode && header.cwd === '/state/work' &&
      !header.isSeeded && !header.origin && !header.parentSession, 409, 'unexpected_history');
    for (const event of events) {
      requireThat(event.seq === offset++ && offset <= 4096, 409, 'history_limit');
      if (expected && event.type === 'user/message' && event.data.id === expected.messageId) {
        requireThat(event.data.source.kind === 'user' && event.data.content.length === 1 &&
          event.data.content[0].type === 'text' && event.data.content[0].text === expected.input.text, 409, 'unexpected_history');
        identified++;
      }
      if (event.type === 'request/header') {
        const route = event.data.header.config;
        requireThat(route.provider === 'm24' && route.model === 'local', 409, 'unexpected_history');
      }
      projection.push({ method: 'session.event', params: { sessionId: row.native, event } });
    }
    if (events.length < 64) break;
  }
  if (expected) requireThat(identified === 1, 409, 'uncertain');
}

function channel(worker, row, check) {
  const scope = { tenant: row.tenant, user: row.owner, conversation: row.id, store: row.store, session: row.native };
  const broker = openBroker(worker, scope);
  return async (method, params) => {
    check();
    return broker.call(broker.grant, method, params);
  };
}

export class Chat {
  #active = new Map();
  #reads = new Map();
  constructor({ db, path, supervisor, audit, timeoutMs, operations }) {
    this.operations = operations;
    this.projects = new Projects(db, supervisor, operations);
    this.catalog = new Catalog(db, this.projects);
    this.timeoutMs = timeoutMs;
    this.first = new FirstSend(path);
    this.supervisor = supervisor;
    this.audit = audit;
  }
  async send(who, target, input, requestId) {
    const principal = who();
    const existing = target ? this.catalog.resource(principal, 'send', target) : null;
    const scope = { tenant: principal.tenant, owner: principal.user, mode: input.mode, project: input.project ?? null };
    if (existing) requireThat(existing.mode === scope.mode && existing.project === scope.project, 409, 'scope_locked');
    const project = scope.project && this.projects.get(principal, scope.project);
    authorize(principal, target ? 'send' : 'create', scope);
    authorize(principal, 'send', scope);
    const { previous, digest } = this.catalog.receipt(principal, target, input);
    if (previous) {
      const run = this.#active.get(previous.id);
      if (run?.attempt === previous.attempt) await run.accepted;
      else requireThat(['finished', 'blocked'].includes(previous.state), 409, 'uncertain');
      this.catalog.resource(who(), 'history', previous.id);
      return { id: previous.id };
    }
    requireThat(this.#active.size < 4, 429, 'busy');
    requireThat(!existing?.archived && !this.#active.has(target) && !this.#reads.has(target) &&
      !['running', 'failed'].includes(existing?.status), 409, 'busy');
    const request = { tenant: principal.tenant, user: principal.user, token: input.key, text: input.text };
    if (project) requireThat(!project.archived && project.workspace, 409, 'project_closed');
    const personalChat = !project && input.mode === 'chat';
    const releaseQuota = this.operations?.reserve(principal.tenant, 'both');
    let row, release;
    const attempt = randomUUID();
    try {
      row = existing;
      if (!row) {
        let id, native;
        if (personalChat) {
          this.first.expire();
          const reserved = this.first.reserve(request);
          requireThat(reserved.phase === 'reserved', 409, 'uncertain');
          id = reserved.conversation;
          native = reserved.native;
        } else {
          id = randomUUID();
          native = randomUUID();
        }
        const store = project?.store ?? this.supervisor.allocate(principal, native).store;
        row = { ...scope, id, native, store, workspace: project?.workspace };
      }
      release = project ? this.projects.fence(project.id) : undefined;
      this.catalog.claim(principal, row.id, input.key, digest, attempt);
    } catch (error) { release?.(); releaseQuota?.(); throw error; }
    const run = { row, attempt, request, input, requestId, first: !target, personalChat, release, releaseQuota,
      save: !!project && projectRights(principal, project).upload,
      view: new Projection(row.native, attempt, row.mode),
      check: () => {
        const current = who();
        authorize(current, 'send', row);
        authorize(current, 'events', row);
        if (!target) authorize(current, 'create', row);
        if (project) {
          const fresh = this.projects.get(current, project.id);
          requireThat(fresh.revision === project.revision && !fresh.archived && fresh.workspace === row.workspace);
        }
        return current;
      } };
    this.#active.set(row.id, run);
    run.accepted = this.#start(run);
    await run.accepted;
    run.check();
    return { id: row.id };
  }
  async #start(run) {
    const { row, first, request, input, attempt, view, check } = run;
    try {
      const box = this.supervisor.find(check(), row);
      const worker = run.worker = await box.launch({ session: row.native, mode: row.mode, workspace: row.workspace });
      const call = run.call = channel(worker, row, check);
      check();
      if (first && run.personalChat) {
        const writer = run.writer = this.first.writer(request, worker);
        const allocation = await writer.allocate();
        requireThat(writer.own(allocation) === 'owned', 409, 'allocation_mismatch');
      } else if (first) {
        const receipt = await call('create', { preset: row.mode });
        requireThat(receipt.sessionId === row.native && receipt.preset === row.mode && receipt.registered === !!row.project &&
          receipt.cwd === '/state/work' && receipt.provider === 'm24' && receipt.model === 'local', 409, 'allocation_mismatch');
      } else {
        // Resume flushes a session/end-seed record which is not guaranteed
        // to arrive over the live event hook. Seed through that boundary.
        await call('resume');
        await replay(call, row, view);
        requireThat(view.status === row.status, 409, 'uncertain');
        view.begin(attempt);
      }
      const receive = frame => {
        if (run.ending) return;
        try {
          check();
          if (frame.method === 'interaction' || frame.method === 'note') this.#interaction(run, frame);
          else view.push(frame);
          if (view.status !== 'running') this.#settle(run);
        } catch { this.#settle(run, true); }
      };
      // Include permission and resume records appended before the prompt.
      for (const frame of worker.notifications) receive(frame);
      run.unsubscribe = worker.subscribe(receive);
      requireThat(!run.ending, 409, 'uncertain');
      this.catalog.own(check(), row, input, first, attempt);
      run.watch = setInterval(() => {
        try { check(); } catch { this.#settle(run, true); }
      }, 100);
      worker.closed.then(() => this.#settle(run, true));
      if (run.writer) requireThat(await run.writer.dispatch() === 'sending', 409, 'uncertain');
      else {
        run.messageId = randomUUID();
        const receipt = await call('prompt', { text: input.text, messageId: run.messageId });
        requireThat(receipt.messageId === run.messageId, 409, 'uncertain');
      }
    } catch (error) {
      await this.#settle(run, true);
      throw error;
    }
  }
  #interaction(run, { method, params }) {
    const { row, view } = run;
    requireThat(row.mode === 'standard' && params.sessionId === row.native && params.callId && !run.cancelled);
    if (method === 'note') {
      requireThat(run.callId === params.callId && run.decision && params.allowed === (run.decision === 'allow'));
      if (params.allowed && run.save) run.artifact = params.text;
      view.interact(null, params.allowed ? 'approved' : 'declined');
      return;
    }
    const { request, kind, callId } = params;
    requireThat(!view.pending && (kind === 'question' ? !run.callId : kind === 'approval' && run.callId === callId && run.choice));
    run.callId = callId;
    view.interact({ request, kind, save: run.save }, 'pending');
    run.deadline = setTimeout(() => {
      run.cancelled = true;
      view.interact(null, 'expired');
      run.call('cancel').catch(() => this.#settle(run, true));
    }, this.timeoutMs);
  }
  async answer(who, id, { attempt, request, kind, value }) {
    this.catalog.resource(who(), 'answer', id);
    const run = this.#active.get(id);
    requireThat(run && !run.ending && !run.cancelled && run.attempt === attempt && run.view.pending?.request === request &&
      run.view.pending.kind === kind, 409, 'stale_request');
    run.check();
    requireThat((kind === 'question' ? ['upper', 'lower'] : ['allow', 'deny']).includes(value), 400, 'invalid_answer');
    clearTimeout(run.deadline);
    if (kind === 'question') run.choice = value;
    else run.decision = value;
    run.view.interact(null, 'processing');
    try { await run.call('answer', { request, kind, value }); }
    catch (error) { await this.#settle(run, true); throw error; }
  }
  #settle(run, lost = false) {
    if (!run.ending) run.ending = this.#finish(run, lost);
    return run.ending;
  }
  async #finish(run, lost) {
    clearInterval(run.watch);
    clearTimeout(run.deadline);
    if (run.view.pending) run.view.interact(null, 'cancelled');
    run.unsubscribe?.();
    const { row, worker, view, writer } = run;
    let status = 'failed';
    try {
      if (!lost && worker?.ready) {
        run.check();
        const outcome = view.status;
        if (writer) {
          const result = await writer.finish();
          requireThat(outcome !== 'completed' || result === 'completed', 409, 'uncertain');
        } else {
          await run.call('flush');
          const verified = new Projection(row.native, run.attempt, row.mode);
          await replay(run.call, row, verified, run);
          requireThat(verified.status === outcome && verified.cursor === view.cursor,
            409, 'uncertain');
        }
        run.check();
        await worker.stop();
        if (outcome === 'completed' && run.artifact) {
          this.projects.files.put(run.check(), row.project, { name: `Note-${run.attempt}.txt`, text: run.artifact }, true);
        }
        status = outcome;
      }
    } catch { status = 'failed'; }
    finally {
      if (worker?.ready) await worker.kill();
      if (status === 'failed') view.fail();
      try {
        this.catalog.finish(row.id, run.attempt, status);
        this.audit(run.requestId, row, 'turn', status);
      } finally {
        this.#active.delete(row.id);
        run.release?.();
        run.releaseQuota?.();
      }
    }
  }
  async snapshot(who, id, action = 'history', run = this.#active.get(id)) {
    const row = this.catalog.resource(who(), action, id);
    if (run) {
      await run.accepted;
      if (run.ending) await run.ending;
      this.catalog.resource(who(), action, id);
      return run.view.snapshot(row.owner === who().user);
    }
    let read = this.#reads.get(id);
    if (!read) {
      requireThat(this.#reads.size < 4, 429, 'busy');
      const release = row.project ? this.projects.fence(row.project) : undefined;
      read = this.#cold(who, row, action).finally(() => { release?.(); this.#reads.delete(id); });
      this.#reads.set(id, read);
    }
    const result = await read;
    this.catalog.resource(who(), action, id);
    return result;
  }
  async #cold(who, row, action) {
    const release = this.operations?.reserve(row.tenant, 'worker');
    try { return await this.#replayCold(who, row, action); }
    finally { release?.(); }
  }
  async #replayCold(who, row, action) {
    const worker = await this.supervisor.find(who(), row).launch({ session: row.native, mode: row.mode, workspace: row.workspace });
    try {
      const view = new Projection(row.native, this.catalog.lastAttempt(row.id), row.mode);
      const call = channel(worker, row, () => this.catalog.resource(who(), action, row.id));
      await replay(call, row, view);
      if (row.status === 'failed' || view.status === 'running') view.fail();
      return view.snapshot();
    } finally { await worker.stop(); }
  }
  live(id) { return this.#active.get(id); }
  async cancel(who, id) {
    this.catalog.resource(who(), 'cancel', id);
    const run = this.#active.get(id);
    requireThat(run, 409, 'not_running');
    await run.accepted;
    this.catalog.resource(who(), 'cancel', id);
    requireThat(!run.ending && !run.cancelled, 409, 'not_running');
    run.cancelled = true;
    clearTimeout(run.deadline);
    if (run.view.pending) run.view.interact(null, 'cancelled');
    await run.call('cancel');
  }
  async close() {
    await Promise.allSettled([...this.#reads.values(), ...Array.from(this.#active.values(), run => run.accepted)]);
    await Promise.all([...this.#active.values()].map(run => this.#settle(run, true)));
    this.first.close();
  }
}
