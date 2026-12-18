// M27.B/D synthetic marker audit helper. Inspection of one disposable
// temporary worker: the first call plants distinct synthetic controls, later
// calls verify them, and every scan walks all files under /state and /tmp
// (decompressing session.v4.jsonl.zstd before matching). Marker values travel
// only through the stdin JSON frame; argv, stdout and stderr never carry them
// and in-container failures are coded. Native input/output markers must come
// from the actual native prompt and assistant reply; the controller owns
// before/after phases and the host database. For disposable synthetic
// fixtures only; never for real prompts or external requests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const endpoint = ['--host', 'unix:///var/run/docker.sock'];
const KINDS = ['input', 'output', 'tool', 'result', 'file', 'error', 'event'];

// Fixed in-container program. docker exec inherits the container's configured
// user, i.e. the restricted worker uid:gid, like the m24 audit marker read.
// Expects {"markers":{...}} on stdin, writes one JSON report on stdout.
const PROGRAM = String.raw`
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const UUID = /^[0-9a-f-]{36}$/;
const KINDS = ['input', 'output', 'tool', 'result', 'file', 'error', 'event'];
const CONTROLS = {
  file: '/state/work/m27-file-control',
  tool: '/tmp/m27-tool-control',
  result: '/tmp/m27-result-control',
  event: '/tmp/m27-event-control',
  error: '/tmp/m27-error-control',
};
const ARMED = '/tmp/m27-inspect-armed';
const fail = code => { process.stderr.write(code + '\n'); process.exit(1); };
if (process.getuid() !== process.getgid()) fail('uid-mismatch');
let request;
try { request = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { fail('bad-request'); }
if (!request || typeof request !== 'object' || !request.markers || typeof request.markers !== 'object') fail('bad-markers');
const markers = request.markers;
for (const kind of KINDS) {
  if (typeof markers[kind] !== 'string' || !UUID.test(markers[kind])) fail('bad-markers');
}
if (new Set(KINDS.map(kind => markers[kind])).size !== KINDS.length) fail('markers-not-distinct');
// Exclusive create never follows a symlink and never overwrites.
const planted = kind => {
  try { fs.writeFileSync(CONTROLS[kind], markers[kind], { flag: 'wx', mode: 0o600 }); }
  catch (error) { fail(error.code === 'EEXIST' ? 'control-exists' : 'control-write'); }
};
const intact = kind => {
  let stat;
  try { stat = fs.lstatSync(CONTROLS[kind]); } catch { return false; }
  if (!stat.isFile()) return false;
  try { return fs.readFileSync(CONTROLS[kind]).equals(Buffer.from(markers[kind])); }
  catch { return false; }
};
let armed = false;
try { armed = fs.lstatSync(ARMED).isFile(); } catch { armed = false; }
if (armed) {
  for (const kind of Object.keys(CONTROLS)) if (!intact(kind)) fail('control-drift');
} else {
  try { fs.writeFileSync(ARMED, '1', { flag: 'wx', mode: 0o600 }); }
  catch (error) { fail(error.code === 'EEXIST' ? 'arm-drift' : 'arm-write'); }
  for (const kind of Object.keys(CONTROLS)) planted(kind);
}
const hits = { input: false, output: false, tool: false, result: false, file: false, error: false, event: false };
const needles = KINDS.map(kind => Buffer.from(markers[kind]));
let logs = 0;
const scan = file => {
  let data;
  try {
    data = /session\.v4\.jsonl\.zstd$/.test(file)
      ? zlib.zstdDecompressSync(fs.readFileSync(file))
      : fs.readFileSync(file);
  } catch { fail('scan-read'); }
  if (/session\.v4\.jsonl(\.zstd)?$/.test(file)) logs += 1;
  for (let index = 0; index < needles.length; index += 1) {
    if (data.includes(needles[index])) hits[KINDS[index]] = true;
  }
};
const visit = dir => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { fail('scan-dir'); }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) visit(target);
    else if (entry.isFile()) scan(target);
    else fail('unexpected-entry');
  }
};
for (const root of ['/state', '/tmp']) visit(root);
// The planted controls are the positive control for this scan itself.
for (const kind of Object.keys(CONTROLS)) if (!hits[kind]) fail('self-check');
const parsed = JSON.parse(fs.readFileSync('/state/dsh/storages/workspace.json', 'utf8'));
if (parsed.unit.name !== 'workspace' || parsed.unit.version !== 2 || !parsed.global.initialized ||
    parsed.global.pendingMutation || parsed.global.workspaceIds.length) fail('registry-malformed');
const registered = Object.keys(parsed.tables.workspaces).length;
process.stdout.write(JSON.stringify({ hits, registered, logs }));
`;

export function inspectLive(name, markers) {
  assert.match(name, /^(?:m24-[0-9a-f-]{36}|[0-9a-f]{64})$/, 'expected fixture name or verified container ID');
  if (!markers || typeof markers !== 'object') throw new Error('m27 markers required');
  for (const kind of KINDS) {
    if (typeof markers[kind] !== 'string' || !/^[0-9a-f-]{36}$/.test(markers[kind])) throw new Error('m27 markers incomplete');
  }
  if (new Set(KINDS.map(kind => markers[kind])).size !== KINDS.length) throw new Error('m27 markers not distinct');
  let stdout;
  try {
    const docker = process.env.DSH_ENTERPRISE_DOCKER ?? 'docker';
    stdout = execFileSync(docker, [...endpoint, 'exec', '-i', name, '/usr/bin/node', '-e', PROGRAM], {
      env: { PATH: process.env.PATH }, input: JSON.stringify({ markers }), encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const code = String(error.stderr ?? '').trim();
    throw new Error('m27 live inspection failed: ' + (/^[a-z-]{1,32}$/.test(code) ? code : 'exec error'));
  }
  let report;
  try { report = JSON.parse(stdout); } catch { throw new Error('m27 inspection returned no report'); }
  if (!report || typeof report !== 'object' || !report.hits ||
      KINDS.some(kind => typeof report.hits[kind] !== 'boolean') ||
      !Number.isSafeInteger(report.registered) || report.registered < 0 ||
      !Number.isSafeInteger(report.logs) || report.logs < 0) throw new Error('m27 inspection report invalid');
  return report;
}