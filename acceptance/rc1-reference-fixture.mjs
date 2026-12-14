// Scratch overlay only. Observe one real pre-step without enqueuing or appending its messages.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { encodeSessionReferenceUri, formatSessionReferenceMention } from '@deepseek-ai/dsh-session-reference/grammar';

export const inject = ['auth', 'agents', 'sessionQuery', 'sessionAccess', 'deepseekLlmApiExtensions'];

function requireIdle(agent) {
  // A prior request header could trigger model-switch or pressure compaction.
  assert.ok(agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
    && agent.session.requestHeader() === undefined, 'Expected an idle destination without a request header.');
}

async function prepare(ctx, agent, personal, group, enabled) {
  const containsSeed = message => message.content.some(part => part.type === 'text' && part.text.includes(personal.text));
  const surface = await ctx.sessionQuery.readSurface(personal.id);
  assert.ok(surface.events.some(event => event.type === 'user/message' && event.data.source.kind === 'user'
    && containsSeed(event.data)), 'Missing private seed.');
  // Exercise the real request-extension registry on an eligible synthetic
  // session, without a provider transport, key or external request.
  const registry = ctx.deepseekLlmApiExtensions;
  const { fields } = await registry.prepare({
    body: { messages: [] }, hostname: 'api.deepseek.com', sessionId: agent.id, signal: AbortSignal.timeout(5000),
  });
  const headers = registry.headers({ sessionId: agent.id });
  assert.ok(!Object.hasOwn(fields, 'dsh_session_log') && !Object.hasOwn(fields, 'dsh_plugin_packages'));
  const journal = await ctx.sessionQuery.readSurface(agent.id);
  assert.ok(journal.events.some(event => event.type === 'user/message'
    && event.data.content.some(part => part.type === 'text' && part.text.includes(group.text))));
  const capture = JSON.stringify({ fields, headers });
  assert.ok(!capture.includes(group.text) && !capture.includes(personal.text));
  assert.equal(ctx.get('sessionTelemetry'), undefined);
  assert.equal(ctx.get('sessionLogDeepSeek'), undefined);
  const tools = agent.ctx.tools;
  assert.ok(tools.get('read', agent));
  assert.equal(tools.get('plugin_manager', agent), undefined);
  assert.equal(tools.checkGuards({ agent, name: 'plugin_manager' })?.info.code, 'PROFILE_CHANGE_DENIED');
  assert.equal(tools.checkGuards({ agent, name: 'read' }), undefined);
  const plain = 'M11 plain text';
  const literals = [plain, formatSessionReferenceMention({ sessionId: personal.id, label: 'Private seed' }),
    encodeSessionReferenceUri(personal.id)];
  const direct = createUserMessage({
    source: { kind: 'user' }, content: literals.map(text => ({ type: 'text', text })),
  });
  const messages = [direct];
  const modelSelection = { provider: 'fixture', model: 'fixture' };
  let calls = 0;
  const terminal = () => {
    calls++;
    return Promise.resolve({ kind: 'enter', messages });
  };
  requireIdle(agent);
  const signal = AbortSignal.timeout(5000);
  const decision = await ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step', {
    agent, messages, turn: 2, step: 1, signal, modelSelection,
  }, terminal);
  requireIdle(agent);
  assert.ok(!signal.aborted && calls === 1 && decision.kind === 'enter', 'Preparation did not complete.');
  assert.ok(decision.messages.some(({ source }) => source.kind === 'time-context' && source.form === 'snapshot'),
    'Missing preset clock.');
  const users = decision.messages.filter(message => message.source.kind === 'user');
  const expected = enabled ? [plain, '@Private seed', `@${personal.id}`] : literals;
  assert.ok(users.length === 1 && users[0].id === direct.id && users[0].content.length === expected.length
    && users[0].content.every((part, i) => part.type === 'text' && part.text === expected[i]), 'Unexpected direct text.');
  const recalls = decision.messages.filter(message => message.source.kind === 'session-reference');
  if (enabled) {
    assert.ok(recalls.length === 1 && recalls[0].source.form === 'recall' && recalls[0].source.references.length === 1
      && recalls[0].source.references[0].sessionId === personal.id && containsSeed(recalls[0]), 'Expected one source recall.');
  } else {
    assert.ok(recalls.length === 0 && !JSON.stringify(decision).includes(personal.text), 'Unexpected private recall.');
  }
}

export function apply(ctx, { mode, personal, group }) {
  const groupId = group.id;
  let started = false;
  ctx.effect(() => ctx.auth.registerPolicy(async (endpoint, args, principal) => {
    if (started || endpoint !== 'session/state' || principal?.username !== 'owner' || args?.request?.sessionId !== groupId) return;
    started = true;
    try {
      assert.ok(ctx.sessionAccess.canWrite(principal, groupId) && ctx.sessionAccess.canRead(principal, personal.id),
        'Missing source or destination grant.');
      const resolver = ctx.get('sessionReferenceResolver');
      const enabled = mode === 'enabled';
      assert.ok(enabled ? !!resolver : mode === 'default' && resolver === undefined, 'Unexpected resolver registration.');
      const agent = ctx.agents.get(groupId);
      assert.ok(agent?.id === groupId, 'Missing live destination.');
      await prepare(ctx, agent, personal, group, enabled);
      writeFileSync(join(process.env.ROOT, `m11-step-${mode}`), '', { mode: 0o600, flag: 'wx' });
    } catch {
      return { code: 'fixture-refused', message: 'Reference preparation check failed.' };
    }
  }));
}
