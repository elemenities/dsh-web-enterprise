// Runs in the clean source export staged by acceptance/product.sh, beside
// the locked runtime. Host peer types come from that installation, not lib/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const output = process.argv[2];
if (process.argv.length !== 3 || !output) throw new Error('usage: npm run build -- <new package directory>');
mkdirSync(output);
// noEmitOnError checks the whole program before emitting any JavaScript.
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.json', '--outDir', join(output, 'lib')], { stdio: 'inherit' });
for (const file of ['package.json', 'cordis.patch.yml']) copyFileSync(join('enterprise', file), join(output, file));
