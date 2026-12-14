// M27.D orphan recovery: a real controller takes a hard SIGKILL while a
// temporary worker is mid-turn. The container's own 30s watchdog must remove
// it; nothing of the synthetic session may survive in the known scratch area.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { request } from 'node:http';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createInterface } from 'node:readline';

const root = process.env.M24_ROOT;
const endpoint = ['--host', 'unix:///var/run/docker.sock'];
const docker = (args, timeout = 15000) =>
  execFileSync('docker', [...endpoint, ...args], { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 }).trim();

// Synthetic helper: same sandbox as the product rooms, temporary mode only.
// It reports the container name and scratch path, then waits to be killed.
const helperSource = `
  import { randomUUID } from 'node:crypto';
  import { sandbox } from '../m24/sandbox.mjs';
  const box = sandbox({ after: () => {} }, { temporary: true });
  const worker = await box.launch();
  const delta = worker.nextDelta();
  await worker.call('create', { preset: 'chat' });
  await worker.call('prompt', { text: 'cancel', messageId: randomUUID() });
  await delta;
  process.stdout.write(JSON.stringify({ name: worker.name, scratch: box.scratch }) + '\\n');
  await new Promise(() => {});
`;

test('hard SIGKILL of the controller leaves no orphan container and no artifacts in the own scratch', async t => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', helperSource], {
    cwd: import.meta.dirname,
    stdio: ['ignore', 'pipe', 'ignore'],
    // Explicit environment: no test-runner variables leak into the helper.
    env: { PATH: process.env.PATH, HOME: join(root, 'home'), M24_ROOT: root },
  });
  const exited = once(child, 'exit');
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, 'line', { signal: AbortSignal.timeout(15_000) }),
    exited.then(() => { throw new Error('synthetic controller exited before first delta'); }),
  ]);
  const { name, scratch } = JSON.parse(line);
  assert.match(name, /^m24-[0-9a-f-]{36}$/);
  assert.ok(scratch.startsWith(join(root, 'work') + '/'));
  assert.equal(docker(['ps', '-aq', '--filter', `name=^/${name}$`]).split('\n').filter(Boolean).length, 1,
    'worker must be running before the controller is killed');

  // Docker CLI waits only for exit. Register an Engine removal waiter
  // before killing our helper so even an immediate teardown is observable.
  const removed = new Promise((resolve, reject) => {
    const req = request({ socketPath: '/var/run/docker.sock', method: 'POST',
      path: `/v1.48/containers/${name}/wait?condition=removed`, signal: AbortSignal.timeout(36_000) }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('removal waiter unavailable')); return; }
      child.kill('SIGKILL');
      res.on('error', reject).on('end', resolve).resume();
    });
    req.on('error', reject).end();
  });
  await removed;
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
  assert.equal(docker(['ps', '-aq', '--filter', `name=^/${name}$`]), '');
  // Only the read-only fixture source may remain; no worker output, no state.
  assert.deepEqual(readdirSync(scratch), ['probe']);
});