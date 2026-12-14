import { createInterface } from 'node:readline';
import { mkdirSync, readFileSync, statfsSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { bind } from './service.mjs';

export const inject = ['agents', 'agentPresets', 'sessionPersistence', 'workspaceRegistry', 'appReady', 'llm',
  'tools', 'userQuestions', 'approval'];
const write = frame => process.stdout.write(JSON.stringify(frame) + '\n');

// One pipe, one process, one assignment. The random capability is mounted
// read-only for this boot and is never an argument or a persisted credential.
export function apply(ctx) {
  const session = process.env.M24_SESSION;
  if (process.env.M27_TEMPORARY) {
    if (process.env.M26_MODE !== 'chat' || process.env.M26_WORKSPACE !== 'personal' ||
        ['/state', '/tmp'].some(path => statfsSync(path).type !== 0x01021994) ||
        readFileSync('/sys/fs/cgroup/memory.swap.max', 'utf8').trim() !== '0') {
      throw new Error('ephemeral storage unavailable');
    }
    mkdirSync('/state/work', { mode: 0o700 });
  }
  const capability = readFileSync('/run/m24');
  const execute = bind(ctx, session, (method, params) => write({ method, params }));
  ctx.effect(() => {
    const input = createInterface({ input: process.stdin, terminal: false });
    let serial = Promise.resolve();
    let last = 0;
    const off = ctx.appReady.onReady(() => {
      input.on('line', line => {
        serial = serial.then(async () => {
          let id;
          try {
            const frame = JSON.parse(line);
            id = frame.id;
            const proof = Buffer.from(frame.capability);
            if (proof.length !== capability.length || !timingSafeEqual(proof, capability) ||
                frame.session !== session || !Number.isSafeInteger(id) || id <= last) throw new Error();
            last = id;
            const result = await execute(frame.method, frame.params);
            write({ id, result: result ?? null });
          } catch {
            write({ id, error: { message: 'worker refused' } });
          }
        });
      });
      write({ method: 'ready', params: { sessionId: session } });
    });
    return () => {
      off();
      input.close();
      capability.fill(0);
    };
  }, 'M24: scoped stdio');
}
