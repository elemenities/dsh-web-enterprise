// Runs in the clean source export staged by acceptance/product.sh, beside
// the locked runtime. Host peer types come from that installation, not lib/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const output = process.argv[2];
if (process.argv.length !== 3 || !output) throw new Error('usage: npm run build -- <new package directory>');
mkdirSync(output);
// noEmitOnError checks the whole program before emitting any JavaScript.
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.json', '--outDir', 'compiled'], { stdio: 'inherit' });
// Resolve verifier, schemas and OIDC dependencies only at build time. Cordis
// and all DSH services must remain shared with the launcher.
await build({
  entryPoints: ['compiled/plugins/server/enterprise.js'], outfile: join(output, 'lib/index.js'),
  bundle: true, format: 'esm', platform: 'node', target: 'node26', external: ['@deepseek-ai/*'],
});
for (const file of ['package.json', 'cordis.patch.yml']) copyFileSync(join('enterprise', file), join(output, file));
