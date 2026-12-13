import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { scopeTarget } from '@deepseek-ai/dsh-scope';

// Scratch overlay only. Append to the real journal without submitting work to a model.
export function apply(ctx, { personal, group, reader, outsider, triggers }) {
  const pending = new Map([[personal.id, personal.text], [group.id, group.text]]);
  const observers = { owner: personal.id, reader: reader.id, outsider: outsider.id, admin: group.id };
  const tracked = new Set(Object.values(observers));
  const agents = new Map();
  const probes = new Map(Object.values(triggers).map(probe => [probe.title, probe]));

  ctx.inject(['connection'], scope => {
    const connection = scope.connection;
    connection.fetch.register({
      path: '/api/acceptance-unreviewed', methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch() {
        writeFileSync(join(process.env.ROOT, 'fetch-invoked'), 'invoked', { mode: 0o600 });
        return new Response(null);
      },
    });
    // Startup of the first test Agent follows registration of the packaged providers.
    let recorded = false;
    scope.on('agent/created', ({ agent, source }) => {
      if (recorded || source !== 'startup' || !tracked.has(agent.id)) return;
      const inventory = Array.from(connection._fetchRoutes, ([path, route]) => [path, [...route.methods]]);
      writeFileSync(join(process.env.ROOT, 'fetch-routes.json'), JSON.stringify(inventory), { mode: 0o600 });
      recorded = true;
    });
  });

  ctx.on('agent/created', ({ agent, source }) => {
    if (!tracked.has(agent.id)) return;
    agents.set(agent.id, { agent, lifetime: new AbortController() });
    if (source !== 'startup' || !pending.has(agent.id)) return;
    const text = pending.get(agent.id);
    pending.delete(agent.id);
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }), { surfaceOp: 'append' });
  });
  ctx.on('agent/disposed', ({ agent }) => {
    const current = agents.get(agent.id);
    if (current?.agent !== agent) return;
    agents.delete(agent.id);
    current.lifetime.abort();
  });
  ctx.effect(() => () => {
    for (const { lifetime } of agents.values()) lifetime.abort();
    agents.clear();
  });

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'session/title') return;
    const probe = probes.get(event.data.title);
    if (!probe || session.id !== (probe.role === 'reader' ? reader.id : group.id)) return;
    const current = agents.get(session.id);
    if (!current) throw new Error('Interaction fixture has no live agent');
    probes.delete(probe.title);
    // Never make the rename wait for the browser to answer the waterfall.
    void run(current.agent, current.lifetime.signal, probe);
  });

  async function run(agent, signal, { tag, reason, callId }) {
    // The forwarded-event source queues both the waterfall and the emits in
    // dispatch order. Give every observer an independently readable fence.
    function fence(phase) {
      for (const [role, id] of Object.entries(observers)) {
        ctx.emit('api-session/error', id, `${tag}:${phase}:${role}`);
      }
    }

    let outcome = 'unexpected';
    let delegated = false;
    try {
      const questions = callId ? ctx.get('userQuestions') : undefined;
      if (callId && !questions?.askTimed) {
        fence('missing-provider');
        return;
      }
      const reply = callId
        ? questions.askTimed({
          agent, questions: [{ id: 'q', question: 'Synthetic question' }], signal,
        }, callId, 30000)
        : ctx.waterfall(scopeTarget(agent, agent), 'approval/request', {
          agent, toolName: 'acceptance', reason, signal,
        }, () => {
          delegated = true;
          return Promise.resolve('unavailable');
        });
      fence('start');
      const value = await reply;
      if (callId) {
        const item = value?.answers?.[0];
        if (value?.answers?.length === 1 && item.id === 'q' && item.custom === 'ok'
          && Array.isArray(item.selected) && !item.selected.length) outcome = 'answered';
      } else if (delegated && value === 'unavailable') {
        outcome = 'fallback';
      } else if (!delegated && (value === 'allowed-once' || value === 'rejected')) {
        outcome = value;
      }
    } catch (error) {
      if (error.name === 'AcceptanceError' && error.message === reason) outcome = 'exception';
    }
    if (signal.aborted) return;
    ctx.emit('api-session/error', agent.id, `${tag}:host:${outcome}`);
    fence('finish');
  }
}
