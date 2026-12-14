// A deterministic adapter only at the model boundary. No provider SDK, HTTP,
// synthetic session records or replacement agent loop. Not a deployable route.
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

export const inject = ['llm', 'agents', 'agentPresets', 'workspaceRegistry', 'appReady'];
const observe = value => process.stderr.write('M24 ' + JSON.stringify(value) + '\n');

export function apply(ctx) {
  const id = process.env.M24_SESSION;
  class LocalRoute extends LlmAdapter {
    async resolveModel(provider, model) {
      if (provider !== 'm24' || model !== 'local') throw new Error('route denied');
      return { provider, id: model, name: model };
    }
    async *stream({ messages, tools = [], signal, provider, model }) {
      const agent = ctx.agents.get(id);
      const preset = ctx.agentPresets.composedPreset(agent.ctx);
      if (preset !== process.env.M26_MODE || agent.session.header.cwd !== '/state/work' ||
          provider !== 'm24' || model !== 'local') throw new Error('selection drift');
      const names = tools.map(tool => tool.name).sort();
      if (process.env.M27_TEMPORARY && names.length) throw new Error('temporary tools refused');
      if (preset === 'chat' ? names.some(name => !['web_search', 'web_fetch'].includes(name)) :
          names.length !== 1 || names[0] !== 'format_note') throw new Error('unexpected tools');
      const users = messages.filter(item => item.role === 'user' && item.source?.kind === 'user');
      const prompt = users.at(-1).content.findLast(block => block.type === 'text').text;
      observe({ kind: 'request', preset, provider, model, tools: names, users: users.length,
        registered: ctx.workspaceRegistry.list().some(entry => entry.sessionIds.includes(id)) });
      let response = process.env.M27_TEMPORARY ? `${prompt} · ${crypto.randomUUID()}` : prompt;
      if (preset === 'standard' && (prompt.startsWith('note:') || prompt === 'delegate')) {
        const result = messages.slice(messages.lastIndexOf(users.at(-1)) + 1).findLast(m => m.role === 'tool');
        if (!result) {
          const name = prompt === 'delegate' ? 'subagent' : 'format_note';
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: crypto.randomUUID(), name,
            arguments: JSON.stringify({ text: prompt.slice(5).trim() }) } };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        response = result.isError ? 'Tool refused' : result.content.filter(b => b.type === 'text').map(b => b.text).join('');
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'reply:' };
      if (prompt === 'cancel') {
        if (!signal.aborted) await once(signal, 'abort');
        signal.throwIfAborted();
      }
      // Keep the first chunk observable across the loopback browser boundary.
      await delay(300, undefined, { signal });
      if (prompt === 'fixture:failure') throw new Error('offline fixture failure');
      if (process.env.M27_TEMPORARY && /^fixture:failure:[0-9a-f-]{36}$/.test(prompt)) throw new Error(prompt);
      yield { type: 'text-delta', index: 0, text: response };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'reply:' + response } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['m24'], new LocalRoute());
  ctx.effect(() => ctx.appReady.onReady(() => {
    const limit = key => readFileSync('/sys/fs/cgroup/' + key, 'utf8').trim();
    // No HTTP or other TCP ingress, even on the worker's loopback.
    for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
      if (existsSync(path) && readFileSync(path, 'utf8').split('\n').some(line => line.trim().split(/\s+/)[3] === '0A')) {
        throw new Error('unexpected TCP listener');
      }
    }
    observe({ kind: 'isolation', uid: process.getuid(), gid: process.getgid(),
      network: Object.keys(networkInterfaces()), docker: existsSync('/var/run/docker.sock'),
      marker: !!process.env.M24_CONTROL_MARKER, cpu: limit('cpu.max'), memory: limit('memory.max'), pids: limit('pids.max') });
  }), 'M24: observe fixture containment');
}
