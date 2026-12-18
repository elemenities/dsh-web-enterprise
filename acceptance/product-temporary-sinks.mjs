// Synthetic fixtures only. Resolve a worker from the installed controller's
// launch receipt before inspecting or terminating it. No marker in Docker argv.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { zstdDecompressSync } from 'node:zlib';
import { inspectLive } from './inspect.mjs';

const docker = (...args) => execFileSync(process.env.DSH_ENTERPRISE_DOCKER,
  ['--host', 'unix:///var/run/docker.sock', ...args], { env: {}, timeout: 5000, encoding: 'utf8', stdio: 'pipe' }).trim();

export async function sinkAudit({ store, fixtureState, path, audit, diagnostics }, { id, control }, markers) {
  const catalog = join(store, 'catalog.sqlite');
  const db = new DatabaseSync(catalog, { readOnly: true });
  const { launch } = db.prepare('SELECT launch FROM controller WHERE slot=1').get();
  const row = db.prepare('SELECT tenant, owner, session FROM conversations WHERE id=?').get(id);
  db.close();
  assert.match(launch, /^[a-f0-9-]{36}$/);
  const staging = join(store, `temporary-${launch}`);
  const binding = createHash('sha256').update(JSON.stringify([row.tenant, row.owner, row.session])).digest('hex');
  const workers = () => docker('ps', '-aq', '--no-trunc', '--filter', `label=dsh.enterprise=${launch}`, '--filter', 'label=dsh.temporary');
  assert.equal(workers(), '');
  let worker, birth;
  const before = [];
  function clean(bytes) {
    for (const [kind, needle] of Object.entries(markers)) assert.ok(!bytes.includes(needle), `${kind} marker in a persistent sink`);
  }
  async function durable(initial = false) {
    const scan = bytes => { clean(bytes); if (initial) before.push(bytes); };
    // Recheck earlier snapshots once the model has generated its own marker.
    for (const bytes of before) clean(bytes);
    const out = mkdtempSync(join(tmpdir(), 'backup-'));
    try {
      const copy = join(out, 'catalog.sqlite');
      const source = new DatabaseSync(catalog, { readOnly: true });
      try { await backup(source, copy); } finally { source.close(); }
      const restored = new DatabaseSync(copy, { readOnly: true });
      try {
        assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        const entries = restored.prepare('SELECT id,title FROM conversations JOIN history USING(id)').all();
        assert.equal(entries.length, 1);
        assert.ok(entries[0].id === id && entries[0].title === control);
        assert.equal(restored.prepare('SELECT count(*) n FROM receipts').get().n, 1);
      } finally { restored.close(); }
      for (const file of [copy, catalog]) {
        const bytes = readFileSync(file);
        assert.ok(bytes.includes(control));
        scan(bytes);
      }
    } finally { rmSync(out, { recursive: true }); }
    const log = readFileSync(audit);
    assert.ok(log.includes('chat.send'));
    assert.ok(diagnostics().includes('dsh enterprise:'));
    scan(log); scan(diagnostics()); scan(readFileSync(path));
    for (const entry of readdirSync(store, { withFileTypes: true })) {
      if (entry.isFile()) scan(readFileSync(join(store, entry.name)));
      else assert.ok(entry.isDirectory() && [binding, `temporary-${launch}`].includes(entry.name), 'unexpected durable store');
    }
    if (existsSync(staging)) {
      for (const entry of readdirSync(staging, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        assert.ok(entry.isFile() && ['worker.mjs', 'model.mjs', 'patch.json'].includes(entry.name));
        scan(readFileSync(join(entry.parentPath, entry.name)));
      }
    }
    const files = fixtureState(store, binding, ['/usr/bin/find', '/state', '-type', 'f']).toString().trim().split('\n');
    const logs = files.filter(f => f.endsWith('/session.v4.jsonl.zstd'));
    assert.ok(logs.length === 1 && logs[0].endsWith(`/${row.session}/session.v4.jsonl.zstd`));
    const native = zstdDecompressSync(fixtureState(store, binding, ['/usr/bin/cat', logs[0]]));
    assert.ok(native.includes(control));
    scan(native);
    scan(fixtureState(store, binding, ['/usr/bin/find', '/state', '-type', 'f', '-exec', '/usr/bin/cat', '{}', '+']));
  }
  await durable(true);
  function live(sent) {
    if (!worker) {
      worker = workers();
      assert.match(worker, /^[0-9a-f]{64}$/);
      const [info] = JSON.parse(docker('inspect', worker));
      assert.equal(info.Config.Labels['dsh.enterprise'], launch);
      assert.match(info.Config.Labels['dsh.temporary'], /^[a-f0-9-]{36}$/);
      assert.equal(info.HostConfig.NetworkMode, 'none');
      assert.equal(info.HostConfig.LogConfig.Type, 'none');
      assert.ok(!info.LogPath && info.HostConfig.AutoRemove && info.HostConfig.ReadonlyRootfs);
      assert.ok(info.Mounts.every(m => m.Type === 'bind' && !m.RW));
      const code = info.Mounts.find(m => m.Destination === '/opt/runtime/plugin').Source;
      assert.ok(code.startsWith(staging + '/'));
      const layers = JSON.parse(readFileSync(join(code, 'patch.json')));
      for (const id of ['session-log-deepseek', 'session-telemetry-otel', 'otel', 'mcp-manager', 'command-feedback']) {
        assert.ok(layers.find(row => row.id === id)?.disabled);
      }
      assert.deepEqual(layers.find(row => row.id === 'session-query-sqlite').config, { openAt: 'never', path: ':memory:' });
      birth = `/proc/${info.State.Pid}/stat`;
      assert.ok(existsSync(birth));
    }
    const { hits, registered, logs } = inspectLive(worker, markers);
    assert.equal(registered, 0);
    assert.equal(logs, 1);
    for (const [key, hit] of Object.entries(hits)) assert.equal(hit, !['input', 'output'].includes(key) || sent, key);
  }
  async function gone() {
    assert.ok(worker);
    const deadline = Date.now() + 36_000;
    while (docker('ps', '-aq', '--no-trunc', '--filter', `id=${worker}`) || existsSync(birth)) {
      assert.ok(Date.now() < deadline, 'temporary worker survived cleanup');
      await delay(100);
    }
    assert.equal(workers(), '');
  }
  return { durable, live, gone, staging, kill() { assert.equal(workers(), worker); docker('kill', worker); } };
}
