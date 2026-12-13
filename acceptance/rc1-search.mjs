import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { cardSample } from './rc1-plugin-cases.mjs';

// Metadata-free RGB rows. Each starts with PNG filter 0.
function png(width, height, rgb) {
  const stride = 1 + 3 * width;
  const pixels = Buffer.alloc(stride * height);
  const color = Buffer.from(rgb);
  for (let row = 0; row < pixels.length; row += stride) pixels.fill(color, row + 1, row + stride);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(name, data) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function seedImage(store, name, width, height, rgb) {
  const data = png(width, height, rgb);
  const ref = await store.saveImage({ data, mediaType: 'image/png', name });
  const stored = await store.readImage(ref);
  assert.ok(ref.mediaType === 'image/png' && ref.name === name && ref.width === width && ref.height === height);
  assert.ok(ref.bytes === data.length && data.equals(stored.data));
  return { ref, data: data.toString('base64') };
}

// Scratch overlay only. Append to the real journal without submitting work to a model.
export function apply(ctx, { personal, group, reader, outsider, triggers }) {
  const pending = new Map();
  const observers = { owner: personal.id, reader: reader.id, outsider: outsider.id, admin: group.id };
  const tracked = new Set(Object.values(observers));
  const agents = new Map();
  const probes = new Map(Object.values(triggers).map(probe => [probe.title, probe]));

  ctx.inject(['attachments'], async scope => {
    try {
      const amber = await seedImage(scope.attachments, 'personal-amber.png', 160, 96, [238, 152, 32]);
      const teal = await seedImage(scope.attachments, 'group-teal.png', 192, 112, [8, 161, 151]);
      assert.notEqual(amber.ref.attachmentId, teal.ref.attachmentId);
      pending.set(personal.id, { text: personal.text, attachment: amber.ref });
      pending.set(group.id, { text: group.text, attachment: teal.ref });
      writeFileSync(join(process.env.ROOT, 'image-seeds.json'), JSON.stringify({
        [personal.id]: amber, [group.id]: teal,
      }), { mode: 0o600, flag: 'wx' });
      process.stdout.write('rc1: image seeds ready\n');
    } catch {
      process.stdout.write('rc1: image seeds failed\n');
    }
  });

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
    const { text, attachment } = pending.get(agent.id);
    pending.delete(agent.id);
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }, { type: 'image', attachment }], source: { kind: 'user' },
    }), { surfaceOp: 'append' });
    if (agent.id === group.id) {
      const card = JSON.stringify({
        action: 'enable_official_plugin', title: cardSample.hidden, brief: 'Archived fixture', details: { name: 'm10-inert' },
      });
      const answer = [
        cardSample.prose, '', '```text', cardSample.code, '```', '', '```action-card', card, '```',
      ].join('\n');
      const message = createAssistantMessage({
        source: { provider: 'fixture', model: 'fixture' }, content: [{ type: 'text', text: answer }],
      });
      agent.session.append('turn/start', { turn: 1 });
      agent.session.append('step/start', { turn: 1, step: 1 });
      agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message }, { surfaceOp: 'append' });
      agent.session.append('step/end', { turn: 1, step: 1 });
      agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    }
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
