import { freezeMessage } from '@deepseek-ai/dsh-llm';
import { standard } from './standard.mjs';

const cwd = '/state/work';
const agentOptions = { provider: 'm24', model: 'local' };
const fields = new Map([
  ['create', ['preset']], ['prompt', ['text', 'messageId']], ['page', ['offset', 'limit']],
  ['stat', []], ['resume', []], ['cancel', []], ['flush', []],
  ['answer', ['kind', 'request', 'value']], ['register', ['name']], ['rename', ['name']], ['unregister', []], ['workspace', []],
]);

// The worker owns one server-assigned session. No wire-selected path, model,
// prompt command, tool, tenant, history target or preset fallback.
export function bind(ctx, sessionId, notify) {
  let handle;
  const preset = process.env.M26_MODE;
  const workspace = process.env.M26_WORKSPACE;
  const manager = process.env.M26_MANAGE === '1';
  const interaction = preset === 'standard' ? standard(ctx, sessionId, notify) : null;
  const registration = () => ctx.workspaceRegistry.get(workspace);
  ctx.on('session/event', (session, event) => {
    if (session.id === sessionId) notify('session.event', { sessionId, event });
  });
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent === handle?.agent && frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
      notify('delta', { sessionId, text: frame.chunk.text });
    }
  });

  function selection(agent) {
    const route = agent.model.current();
    if (agent.session.id !== sessionId || agent.session.header.cwd !== cwd ||
        ctx.agentPresets.presetForSession(agent.session) !== preset ||
        route?.provider !== agentOptions.provider || route.model !== agentOptions.model) throw new Error('selection refused');
    return { sessionId: agent.session.id, cwd: agent.session.header.cwd, preset, provider: route.provider, model: route.model };
  }

  async function open(resume) {
    if (handle || manager || workspace === 'retired' || workspace === 'new') throw new Error('not executable');
    const project = registration();
    if (workspace !== 'personal' && (project?.path !== cwd || project.sessionIds.includes(sessionId) !== resume)) {
      throw new Error('workspace mismatch');
    }
    const setup = async (agentCtx, agent) => {
      // Validate restored selection *before* attaching any preset to an Agent.
      selection(agent);
      await ctx.agentPresets.mount(agentCtx, preset);
      if (interaction) interaction.attach(agentCtx, agent);
    };
    const next = resume
      ? await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
      : await ctx.agents.create({ sessionId, meta: { cwd, agentPreset: preset }, agentOptions, setup });
    try {
      const live = selection(next.agent);
      if (ctx.agentPresets.composedPreset(next.agent.ctx) !== live.preset) throw new Error('wrong composition');
      await ctx.sessionPersistence.flush();
      if (project && !resume) await project.attachSession(sessionId);
      const owners = ctx.workspaceRegistry.list().filter(row => row.sessionIds.includes(sessionId));
      const registered = owners.length === 1 && owners[0].id === workspace;
      if (project ? !registered : owners.length !== 0) throw new Error('unexpected registered workspace');
      handle = next;
      return { ...live, registered };
    } catch (error) {
      await next.dispose();
      throw error;
    }
  }

  return async function call(method, params) {
    const allowed = fields.get(method);
    if (process.env.M27_TEMPORARY && !['stat', 'create', 'prompt', 'flush', 'cancel'].includes(method)) {
      throw new Error('temporary command refused');
    }
    if (!allowed || !params || typeof params !== 'object' || Array.isArray(params) ||
        Object.keys(params).length !== allowed.length || !allowed.every(key => Object.hasOwn(params, key))) {
      throw new Error('unexpected command or arguments');
    }
    if (manager && method !== 'stat') {
      if (Object.hasOwn(params, 'name') && (typeof params.name !== 'string' || !params.name || params.name.length > 64)) {
        throw new Error('bad name');
      }
      if (method === 'register' && workspace === 'new' && !ctx.workspaceRegistry.list().length) {
        const created = await ctx.workspaceRegistry.create(cwd, params.name);
        return { id: created.id };
      }
      const project = registration();
      if (!project || project.path !== cwd) throw new Error('registration missing');
      if (method === 'rename') { await project.setTitle(params.name); return {}; }
      if (method === 'unregister') return { removed: await ctx.workspaceRegistry.delete(workspace) };
      if (method === 'workspace') return { id: project.id, name: project.title, sessions: project.sessionIds };
      throw new Error('management only');
    }
    if (method === 'page') {
      if (workspace !== 'personal' && workspace !== 'retired' && !registration()?.sessionIds.includes(sessionId)) {
        throw new Error('unregistered session');
      }
      const { offset, limit } = params;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 64) {
        throw new Error('invalid page');
      }
      const reader = await ctx.sessionPersistence.open(sessionId, 'read');
      try {
        const { events } = await reader.read(offset, limit);
        return { events, header: reader.header };
      } finally { await reader.close(); }
    }
    if (method === 'stat') return { exists: !!await ctx.sessionPersistence.stat(sessionId) };
    if (method === 'create' && params.preset === preset) return open(false);
    if (method === 'resume') {
      const snapshot = await ctx.sessionPersistence.stat(sessionId);
      if (!snapshot || snapshot.header.origin === 'subagent' || snapshot.header.cwd !== cwd) throw new Error('invalid resume');
      return open(true);
    }
    if (!handle) throw new Error('not attached');
    const { agent } = handle;
    if (method === 'prompt') {
      const { text, messageId } = params;
      if (typeof text !== 'string' || !text || text.length > 4096 || typeof messageId !== 'string' ||
          !/^[0-9a-f-]{36}$/.test(messageId) || agent.status !== 'idle') throw new Error('invalid prompt');
      selection(agent);
      agent.followup(freezeMessage({ id: messageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }));
      return { messageId };
    }
    if (method === 'answer' && interaction) {
      selection(agent);
      return interaction.answer(params);
    }
    if (method === 'cancel') return agent.cancel({ kind: 'user' });
    if (method === 'flush') {
      await agent.whenIdle();
      await ctx.sessionPersistence.flush();
      return {};
    }
    throw new Error('unsupported operation');
  };
}
