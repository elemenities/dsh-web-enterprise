// Runs in the clean source export staged by acceptance/product.sh, beside
// the locked runtime. Host peer types come from that installation, not lib/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
  entryPoints: { index: 'compiled/plugins/server/enterprise.js', worker: 'compiled/packages/dsh-compat/worker.js' },
  outdir: join(output, 'lib'), outExtension: { '.js': '.mjs' },
  bundle: true, format: 'esm', platform: 'node', target: 'node26', external: ['@deepseek-ai/*'],
});
renameSync(join(output, 'lib/index.mjs'), join(output, 'lib/index.js'));
await build({
  entryPoints: ['compiled/plugins/client/shell/app.js'], outfile: join(output, 'lib/stillroom.js'),
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
});
copyFileSync('plugins/client/shell/index.html', join(output, 'lib/index.html'));
writeFileSync(join(output, 'lib/stillroom.css'), ['style.css', 'admin.css', 'projects.css', 'temporary.css']
  .map(file => readFileSync(join('plugins/client/shell', file), 'utf8')).join('\n'));
copyFileSync('packages/migration/offline.mjs', join(output, 'lib/offline.mjs'));
for (const file of ['package.json', 'cordis.patch.yml']) copyFileSync(join('enterprise', file), join(output, file));
