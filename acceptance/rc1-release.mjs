// Run through rc1-release.sh only. The wrapper owns the lifetime of the private root.
import { readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { run } from 'node:test';

const root = process.env.ROOT;
function requireFreshRoot() {
  if (readdirSync(root).some(name => name.endsWith('.png'))) throw new Error();
}

let stage = 'setup';
try {
  if (process.version !== 'v26.13.1' || process.argv.length !== 2 || !process.stdin.isTTY ||
      !root || !isAbsolute(root) || root === '/' || root !== resolve(root)) throw new Error();
  const check = join(root, 'runtime/check');
  if (process.env.PLUGIN !== check || process.cwd() !== check || import.meta.dirname !== join(check, 'acceptance')) throw new Error();
  requireFreshRoot();
  const {
    collectRun, captureNames, verifyCaptures, confirmReview,
    unaryPolicy, directPolicy, reportCode, policyCode,
  } = await import('./rc1-release-gate.mjs');

  stage = 'focused';
  // Discard queued terminal lines during testing. Only a fresh answer at review counts.
  process.stdin.resume();
  const focused = [
    'admission', 'auth-smoke', 'smoke', 'stream-access', 'fetch-access',
    'unary-coverage', 'direct-coverage', 'release-gate',
  ].map(name => join(check, 'test', `${name}.test.mjs`));
  const { passed } = await collectRun(run({ files: focused, isolation: 'process' }), focused);
  console.log(`PASS focused ${passed}`);

  stage = 'packed';
  requireFreshRoot();
  const packed = [join(check, 'acceptance/rc1.mjs')];
  const result = await collectRun(run({ files: packed, isolation: 'process' }), packed, true);
  const { integrity, runtime, profile, cache, boots, contexts, captures } = result.receipt;
  console.log(`PASS packed ${result.passed} boots=${boots.length} contexts=${contexts.length}`);
  console.log(`plugin ${integrity}; lock SHA256 runtime ${runtime}, profile ${profile}`);
  console.log(`CACHE login=${cache.login} session=${cache.session} shell=${cache.shell}`);

  stage = 'captures';
  verifyCaptures(root, captures);
  console.log(`REVIEW ${root}`);
  console.log(captureNames.map(name => `${name}.png`).join(' '));
  stage = 'review';
  await confirmReview(process.stdin, process.stdout);
  stage = 'captures';
  verifyCaptures(root, captures);

  stage = 'policy';
  const [unary, direct] = await Promise.allSettled([unaryPolicy(), directPolicy()]);
  const unaryCode = unary.status === 'fulfilled' ? reportCode('unary', unary.value) : 1;
  const directCode = direct.status === 'fulfilled' ? reportCode('direct', direct.value) : 1;
  const code = policyCode(unaryCode, directCode);
  if (code === 1) throw new Error();
  for (const [kind, { lines, code }] of [['unary', unary.value], ['direct', direct.value]]) {
    console.log(`POLICY ${kind} ${code === 2 ? lines.length : 0}`);
    console.log(lines.join('\n'));
  }
  console.log(code === 0 ? 'GO' : 'HOLD');
  process.exitCode = code;
} catch {
  console.error(`ERROR ${stage}`);
  process.exitCode = 1;
} finally {
  process.stdin.pause();
}
