import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = import.meta.dirname;
const product = dirname(root);
const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length) throw new Error('build expects one new output directory outside the checkout');
const out = resolve(destination);
if (out === product || out.startsWith(product + sep)) throw new Error('refusing output inside the checkout');
const read = path => readFileSync(join(root, path), 'utf8');
const deepseek = `/*! Legacy enterprise plugin: Chammoon/dsh-web-enterprise, @duiba. Private recovery candidate.
DeepSeek Harness
${read('DeepSeek.LICENSE').trim()}
*/`;
const zod = `/*! Zod 4.4.3
${read('node_modules/zod/LICENSE').trim()}
*/`;
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { cwd: root, stdio: 'inherit' });
mkdirSync(out);
const lib = join(out, 'lib');
for (const path of ['package.json', 'README.md', 'cordis.patch.yml', 'src']) {
  cpSync(join(product, path), join(out, path), { recursive: true });
}

// Every public file is a distinct ESM identity. In particular, bundling a
// second copy of AuthService would split the AsyncLocalStorage principal.
const entries = [
  'index.ts', 'core/auth.js', 'core/session-access.js',
  'host/api-enterprise-remotes.ts', 'host/auth-local.js', 'host/connection-enterprise.js',
  'host/enterprise-mux.js', 'host/rpc-access.js', 'host/session-access.js',
  'host/session-attachments.js', 'host/session-mutations.ts', 'host/stream-access.js',
  'host/stream-authority.js', 'host/stream-events.js', 'host/stream-publication.js',
  'host/ui-enterprise.ts', 'host/web-settings.js', 'host/writer-response.ts',
];
const publicFiles = new Set(entries.map(name => resolve(root, name.replace(/\.ts$/, '.js'))));
const options = { absWorkingDir: root, bundle: true, target: 'es2023', charset: 'utf8', legalComments: 'inline' };
for (const entry of entries) {
  const folder = resolve(root, dirname(entry));
  await build({ ...options, entryPoints: [entry], format: 'esm', platform: 'node', packages: 'external',
    outfile: join(lib, entry.replace(/\.ts$/, '.js')), banner: { js: deepseek }, keepNames: true,
    plugins: [{ name: 'shared-public-entries', setup(builder) {
      builder.onResolve({ filter: /^\./ }, ({ kind, resolveDir, path }) => {
        if (kind === 'entry-point') return;
        const file = resolve(resolveDir, path);
        if (!publicFiles.has(file)) return;
        const rel = relative(folder, file);
        return { path: rel.startsWith('.') ? rel : './' + rel, external: true };
      });
    } }],
  });
}

// The loader provides React and DSH primitives. Each factory owns its private
// implementation and is evaluated lazily; no global CommonJS or shared chunks.
const externals = ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'];
const client = [deepseek, zod];
for (const [id, entry] of [
  ['@duiba/dsh-client-connection-enterprise', 'carrier.js'],
  ['@duiba/dsh-api-enterprise-remotes', 'remotes.ts'],
  ['@duiba/dsh-client-ui-enterprise', 'ui.jsx'],
  ['@duiba/dsh-web-enterprise', 'roster.ts'],
]) {
  const result = await build({ ...options, entryPoints: [`browser/${entry}`], format: 'cjs', platform: 'browser',
    write: false, external: externals, loader: { '.css': 'text' }, jsx: 'automatic' });
  client.push(`window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory(require) {
    const module = { exports: {} };
    ${result.outputFiles[0].text}
    return module.exports${entry === 'roster.ts' ? '.compose(require)' : ''};
  } });`);
}
writeFileSync(join(lib, 'client.js'), client.join('\n') + '\n');
