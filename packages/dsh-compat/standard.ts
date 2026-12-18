import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'

type Action = 'question' | 'approval'
type Interaction = { request: string; action: Action }

// One assignment, one root agent, at most one tool call in flight. The
// controller owns deadlines; cancellation reaches both native waterfalls.
export function standard(ctx: Context, session: string, notify: (event: Interaction & { kind: 'interaction' }) => void) {
  let attached = false
  let current: { call: string; action: Action } | undefined
  let pending: (Interaction & { resolve(value: string): void }) | undefined

  async function ask(action: Action, signal: AbortSignal) {
    signal.throwIfAborted()
    if (pending || current?.action !== action) throw new Error('unexpected interaction')
    const request = randomUUID()
    const gate = Promise.withResolvers<string>()
    pending = { request, action, resolve: gate.resolve }
    const abort = () => gate.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      notify({ kind: 'interaction', request, action })
      return await gate.promise
    } finally {
      signal.removeEventListener('abort', abort)
      pending = undefined
    }
  }

  function answer({ request, action, value }: Interaction & { value: string }) {
    if (!pending || pending.request !== request || pending.action !== action ||
        !(action === 'question' ? value === 'upper' || value === 'lower' : value === 'allow' || value === 'deny')) {
      throw new Error('interaction refused')
    }
    pending.resolve(value)
    pending = undefined
  }

  function attach(scope: Context, agent: Agent) {
    if (attached || agent.session.id !== session || agent.session.header.origin === 'subagent') throw new Error('wrong root')
    attached = true
    scope.tools.restrict({ allow: [] })
    scope.tools.register(defineTool({
      name: 'format_note', host: 'independent', description: 'Change the letter case of one note with user approval.',
      parameters: { text: { type: 'string', required: true, description: 'A note of at most 4096 characters.' } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          formatted: { type: 'string', required: true, description: 'The formatted note.' },
        } },
        render: (_args, value) => [{ type: 'text', text: value.formatted }],
      },
      async execute(args, exec) {
        const { signal, callId } = exec
        if (exec.agent !== agent || exec.parent || !callId || exec.rootCallId !== callId || current ||
            Object.keys(args).length !== 1 || typeof args.text !== 'string' || !args.text.length || args.text.length > 4096) {
          throw new Error('note refused')
        }
        current = { call: callId, action: 'question' }
        try {
          const { answers } = await ctx.userQuestions.ask({ agent, signal, questions: [{
            id: 'style', question: 'Letter case?', options: [{ label: 'upper' }, { label: 'lower' }],
          }] })
          signal.throwIfAborted()
          const choice = answers[0]?.selected[0]
          if (choice !== 'upper' && choice !== 'lower') throw new Error('style refused')
          current.action = 'approval'
          const outcome = await ctx.approval.request({ agent, signal, toolName: 'format_note', callId, reason: 'Format this note' })
          signal.throwIfAborted()
          if (outcome !== 'allowed-once') return { formatted: 'Note declined' }
          return { formatted: choice === 'upper' ? args.text.toUpperCase() : args.text.toLowerCase() }
        } finally { current = undefined }
      },
    }))
    scope.on('user-questions/request', async request => {
      if (!request.signal || request.agent !== agent || request.questions.length !== 1 || request.questions[0]?.id !== 'style') {
        throw new Error('unexpected question')
      }
      return { answers: [{ id: 'style', selected: [await ask('question', request.signal)] }] }
    })
    scope.on('approval/request', async request => {
      if (!request.signal || !current || request.agent !== agent || request.toolName !== 'format_note' || request.callId !== current.call) return 'rejected'
      return await ask('approval', request.signal) === 'allow' ? 'allowed-once' : 'rejected'
    })
  }
  return { attach, answer }
}
