// Each Standard worker has exactly one session and one live root agent.
// The supervisor controls the deadline by cancelling the native turn.

import { randomUUID } from 'node:crypto';
import { defineTool } from '@deepseek-ai/dsh-tools';

const QUESTION_ID = 'style';
const APPROVAL_REASON = 'Format this note';
const CASES = new Set(['upper', 'lower']);
const DECISIONS = new Set(['allow', 'deny']);

export function standard({ userQuestions, approval }, sessionId, notify) {
  let attached = false;
  let currentCall;
  let pending;

  function settle(value) {
    const current = pending;
    pending = null;
    current.settle(value);
  }

  function answer(params) {
    const { kind, request, value } = params;
    if (!pending || kind !== pending.kind || request !== pending.request) {
      throw new Error('stale interaction answer');
    }
    const allowed = pending.kind === 'question' ? CASES : DECISIONS;
    if (typeof value !== 'string' || !allowed.has(value)) {
      throw new Error('invalid answer value');
    }
    settle(value);
    return {};
  }

  // One scoped interaction: notify once, await the exact answer, then clean up.
  async function ask(kind, signal) {
    signal.throwIfAborted();
    if (!currentCall || pending) throw new Error('unexpected interaction');
    const request = randomUUID();
    const gate = Promise.withResolvers();
    pending = { kind, request, settle: gate.resolve };
    const abort = () => gate.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      notify('interaction', { sessionId, kind, request, callId: currentCall });
      return await gate.promise;
    } finally {
      signal.removeEventListener('abort', abort);
      if (pending?.request === request) pending = null;
    }
  }

  function attach(agentCtx, agent) {
    if (attached || agent.session.id !== sessionId || agent.session.header.origin === 'subagent') throw new Error('wrong root');
    attached = true;
    agentCtx.tools.restrict({ allow: [] });
    agentCtx.tools.register(defineTool({
      name: 'format_note',
      host: 'independent',
      description: 'Format a short note in the chosen letter case after the user answers and approves.',
      parameters: {
        text: {
          type: 'string',
          required: true,
          description: 'The note text to format, at most 4096 characters.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            formatted: { type: 'string', required: true, description: 'The formatted note.' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.formatted }],
      },
      async execute(args, exec) {
        // Strict argument validation: exactly one string key, 1..4096 characters.
        if (typeof args !== 'object' || args === null || Array.isArray(args) ||
            Object.keys(args).length !== 1 || typeof args.text !== 'string' ||
            args.text.length < 1 || args.text.length > 4096) {
          throw new Error('format_note requires exactly one text of 1..4096 characters');
        }
        const { signal, callId } = exec;
        if (exec.agent !== agent || exec.parent || !callId || exec.rootCallId !== callId || currentCall) throw new Error('wrong caller');
        currentCall = callId;
        try {
          const { answers } = await userQuestions.ask({ agent, signal, questions: [{
            id: QUESTION_ID, question: 'Letter case?', options: [{ label: 'upper' }, { label: 'lower' }],
          }] });
          signal.throwIfAborted();
          const choice = answers[0]?.selected[0];
          if (!CASES.has(choice)) throw new Error('style answer rejected');
          const outcome = await approval.request({
            agent, signal, toolName: 'format_note', callId, reason: APPROVAL_REASON,
          });
          signal.throwIfAborted();
          const allowed = outcome === 'allowed-once';
          const text = !allowed ? '' : choice === 'upper' ? args.text.toUpperCase() : args.text.toLowerCase();
          notify('note', { sessionId, callId, allowed, text });
          return { formatted: allowed ? text : 'Note declined' };
        } finally { currentCall = undefined; }
      },
    }));
    agentCtx.on('user-questions/request', async request => {
      if (request.agent !== agent || request.questions.length !== 1 || request.questions[0].id !== QUESTION_ID) {
        throw new Error('unknown question');
      }
      const choice = await ask('question', request.signal);
      return { answers: [{ id: QUESTION_ID, selected: [choice] }] };
    });
    agentCtx.on('approval/request', async request => {
      if (request.agent !== agent || request.toolName !== 'format_note' || request.callId !== currentCall) return 'rejected';
      return await ask('approval', request.signal) === 'allow' ? 'allowed-once' : 'rejected';
    });
  }

  return { attach, answer };
}