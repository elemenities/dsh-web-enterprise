import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';

function cleanSummary({ success, counts }) {
  return success === true && Number.isSafeInteger(counts?.tests) && counts.tests > 0 &&
    counts.passed === counts.tests && counts.failed === 0 && counts.cancelled === 0 &&
    counts.skipped === 0 && counts.todo === 0;
}

export async function collectRun(events, files, packed = false) {
  try {
    const pending = new Set(Array.isArray(files) ? files : []);
    let invalid = !pending.size || pending.size !== files.length ||
      !files.every(file => typeof file === 'string' && isAbsolute(file)) || (packed && files.length !== 1);
    let passed = 0;
    let total, passId, logId, receipt;

    // Drain even failed runs: the stream owns the isolated test processes.
    for await (const event of events) {
      if (invalid) continue;
      const { type, data } = event ?? {};
      if (!type || (!data && (type === 'test:summary' || type === 'test:pass' || type === 'test:log'))) {
        invalid = true;
      } else if (type === 'test:summary') {
        if (total !== undefined || !cleanSummary(data)) {
          invalid = true;
        } else if (data.file === undefined) {
          total = data.counts.tests;
          invalid = pending.size !== 0 || total !== passed;
        } else {
          invalid = !pending.delete(data.file);
          passed += data.counts.tests;
        }
      } else if (type === 'test:fail' || type === 'test:interrupted') {
        invalid = true;
      } else if (type === 'test:pass' ||
                 (type === 'test:log' && data.message === 'rc1: packed evidence')) {
        if (total !== undefined || data.skip !== undefined || data.todo !== undefined) {
          invalid = true;
        } else if (!packed) {
          invalid = type === 'test:log';
        } else if (data.entryFile !== files[0] || data.name !== 'packed rc.1 web profile' ||
                   !Number.isSafeInteger(data.testId)) {
          invalid = true;
        } else if (type === 'test:pass') {
          invalid = passId !== undefined;
          passId = data.testId;
        } else {
          invalid = logId !== undefined;
          logId = data.testId;
          receipt = data.data;
        }
      }
    }
    if (invalid || total === undefined) throw new Error();
    if (packed) {
      if (passed !== 1 || passId === undefined || passId !== logId) throw new Error();
      validateReceipt(receipt);
    }
    return { passed, receipt };
  } catch {
    throw new Error('invalid-test-run');
  }
}

const boots = ['admission', 'without-access', 'seeded', 'registrations', 'restart'];
const contexts = ['admin', 'outsider', 'owner', 'reader', 'new member'];
const cacheKeys = ['login', 'session', 'shell'];
export const captureNames = Object.freeze(['admin', 'picker', 'reader', 'revoked-reader', 'settings', 'plugins', 'commands']);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function sequence(value, expected) {
  return Array.isArray(value) && value.length === expected.length &&
    expected.every((name, index) => value[index] === name);
}

function integrity(value) {
  if (typeof value !== 'string' || !value.startsWith('sha512-')) return false;
  const encoded = value.slice(7);
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === encoded;
}

function captureHashes(captures) {
  if (!Array.isArray(captures) || captures.length !== captureNames.length) throw new Error();
  const hashes = new Map();
  for (const pair of captures) {
    if (!Array.isArray(pair) || pair.length !== 2 || !captureNames.includes(pair[0]) ||
        hashes.has(pair[0]) || !digest(pair[1])) throw new Error();
    hashes.set(pair[0], pair[1]);
  }
  return hashes;
}

// Test and pack the same snapshot. Require exact membership, not a few
// entrypoints that could still resolve undeclared files from the checkout.
export function validatePack(pack, sources) {
  const expected = new Set(['package.json', 'README.md', 'cordis.patch.yml', ...sources]);
  const required = ['lib/index.js', 'lib/client.js', ...['auth-local', 'api-enterprise-remotes',
    'connection-enterprise', 'session-access', 'ui-enterprise'].map(name => `lib/host/${name}.js`)];
  if (pack?.name !== '@duiba/dsh-web-enterprise' || !integrity(pack.integrity) ||
      !/^[\w.-]+\.tgz$/.test(pack.filename) || !Array.isArray(pack.files) ||
      !required.every(path => expected.has(path)) || !sources.some(path => path.startsWith('src/')) ||
      !sources.every(path => /^(?:lib|src)\/(?!.*(?:^|\/)(?:node_modules|test|acceptance)\/)[\w./-]+\.(?:js|ts|tsx|css)$/.test(path)) ||
      !pack.files.every(file => expected.delete(file?.path)) || expected.size) throw new Error('invalid-package');
}

export function validateReceipt(receipt) {
  try {
    if (!exactKeys(receipt, ['integrity', 'runtime', 'profile', 'cache', 'boots', 'contexts', 'captures']) ||
        !integrity(receipt.integrity) || !digest(receipt.runtime) || !digest(receipt.profile) ||
        !exactKeys(receipt.cache, cacheKeys) || !cacheKeys.every(key => receipt.cache[key] === 'no-store') ||
        !sequence(receipt.boots, boots) || !sequence(receipt.contexts, contexts)) throw new Error();
    captureHashes(receipt.captures);
  } catch {
    throw new Error('invalid-packed-evidence');
  }
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function verifyCaptures(root, captures) {
  try {
    const hashes = captureHashes(captures);
    const images = readdirSync(root).filter(name => name.endsWith('.png'));
    if (images.length !== captureNames.length) throw new Error();
    for (const name of captureNames) {
      const path = join(root, `${name}.png`);
      if (!lstatSync(path).isFile()) throw new Error();
      const bytes = readFileSync(path);
      if (!bytes.subarray(0, pngSignature.length).equals(pngSignature) ||
          createHash('sha256').update(bytes).digest('hex') !== hashes.get(name)) throw new Error();
    }
  } catch {
    throw new Error('invalid-captures');
  }
}

export async function confirmReview(input, output) {
  if (input.readableEnded || input.destroyed || output.writableEnded || output.destroyed) {
    throw new Error('incomplete-review');
  }
  const prompt = createInterface({ input, output });
  const close = () => prompt.close();
  input.once('close', close);
  output.once('error', close);
  prompt.once('SIGINT', close);
  try {
    const answer = await Promise.race([
      once(prompt, 'close'),
      prompt.question('Type REVIEWED after inspecting all seven images: '),
    ]);
    if (answer !== 'REVIEWED') throw new Error();
  } catch {
    throw new Error('incomplete-review');
  } finally {
    input.off('close', close);
    output.off('error', close);
    prompt.close();
  }
}

export async function unaryPolicy() {
  const { validateCases, releaseVerdict } = await import('./rc1-unary.mjs');
  const { unaryCases, roleCases, browserMinimums } = await import('./rc1-unary-cases.mjs');
  validateCases(unaryCases, roleCases, browserMinimums);
  return releaseVerdict(unaryCases);
}

export async function directPolicy() {
  const { directCases, directVerdict } = await import('./rc1-direct-cases.mjs');
  return directVerdict(directCases);
}

export function reportCode(kind, report) {
  if ((kind !== 'unary' && kind !== 'direct') || !Array.isArray(report?.lines)) return 1;
  const { code, lines } = report;
  if (code === 0 && lines.length === 1 && lines[0] === `No recorded ${kind} policy blockers`) return 0;
  if (code !== 2 || !lines.length) return 1;
  for (const line of lines) {
    if (typeof line !== 'string' || !/^HOLD [!-~]+ [!-~]+$/.test(line)) return 1;
  }
  return 2;
}

export function policyCode(unary, direct) {
  if ((unary !== 0 && unary !== 2) || (direct !== 0 && direct !== 2)) return 1;
  return unary === 2 || direct === 2 ? 2 : 0;
}
