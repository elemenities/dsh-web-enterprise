import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { validatePack } from '../acceptance/rc1-release-gate.mjs';
import './compare-policy.mjs';

const [reference, candidate, beforePack, afterPack, buildRoot] = process.argv.slice(2);
const text = path => readFileSync(path, 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const json = data => JSON.parse(JSON.stringify(data)); // values from separate JS realms
const list = root => ['src', 'lib'].flatMap(folder => readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
  .filter(item => item.isFile()).map(item => relative(root, join(item.parentPath, item.name)))).sort();
const inventory = list(reference);
assert.deepEqual(list(candidate), inventory);
for (const file of [beforePack, afterPack]) {
  const [pack] = JSON.parse(text(file));
  validatePack(pack, inventory);
  console.log(`${pack.files.length} packed files: ${pack.integrity}`);
}
for (const file of ['package.json', 'README.md', 'cordis.patch.yml', ...inventory.filter(file => file.startsWith('src/'))]) {
  assert.ok(readFileSync(join(reference, file)).equals(readFileSync(join(candidate, file))), file);
}

async function host(root) {
  const entries = {}, external = new Set();
  for (const file of inventory.filter(file => file.startsWith('lib/') && file !== 'lib/client.js')) {
    const path = resolve(root, file);
    for (const [, name] of text(path).matchAll(/^import\s[^;]*?from ["']([^"']+)["']/gm)) {
      if (!name.startsWith('.')) external.add(name);
    }
    const mod = await import(pathToFileURL(path));
    entries[file] = Object.fromEntries(Object.entries(mod).map(([key, value]) => {
      const shape = { type: typeof value };
      if (typeof value === 'function') {
        shape.arity = value.length;
        shape.inject = value.inject;
        if (value.prototype) shape.methods = Object.getOwnPropertyNames(value.prototype).sort();
        // Typert reflects these argument names as JSON wire keys. A bundler
        // renaming name to name2 still passes arity and decorator checks.
        if (key.endsWith('Gateway')) {
          shape.parameters = Object.fromEntries(shape.methods.filter(method => method !== 'constructor').map(method => {
            const signature = Function.prototype.toString.call(value.prototype[method]);
            return [method, /^[^(]*\(([^)]*)\)/.exec(signature)[1].replace(/\s/g, '')];
          }));
        }
      } else if (key === 'default') shape.members = Object.keys(value).sort();
      else if (key === 'inject' || key === 'name' || key === 'Config' || typeof value === 'string') shape.value = value;
      return [key, shape];
    }));
  }
  return json({ entries, external: [...external].sort() });
}
assert.deepEqual(await host(candidate), await host(reference));

// Describe the actual Zod wire grammar (including readonly/optional/union),
// not generated variable names, JS realms or schema object identity.
function grammar({ def }) {
  const { type, innerType, shape, element, left, right, options, values } = def;
  if (innerType) return [type, grammar(innerType)];
  if (shape) return [type, Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, grammar(v)]))];
  if (element) return [type, grammar(element)];
  if (left && right) return [type, grammar(left), grammar(right)];
  if (options) return [type, options.map(grammar)];
  return values ? [type, values] : type;
}
async function browser(root) {
  const factories = new Map(), modules = new Map(), externals = new Set(), styles = new Map();
  const source = text(join(root, 'lib/client.js'));
  new Script(source).runInNewContext({
    window: { __ModuleLoader__: { load({ id, factory }) { assert.ok(!factories.has(id)); factories.set(id, factory); } } },
    document: {
      querySelector: selector => styles.get(selector) ?? null,
      createElement(tag) { assert.equal(tag, 'style'); return { dataset: {} }; },
      head: { appendChild({ dataset, textContent }) {
        const selector = `style[data-plugin-css=${JSON.stringify(dataset.pluginCss)}]`;
        assert.ok(!styles.has(selector));
        styles.set(selector, [dataset.plugin, digest(textContent)]);
      } },
    },
    URL, TextEncoder, TextDecoder, AbortController, Response, Headers, Request, setTimeout, clearTimeout,
  });
  function load(id) {
    if (modules.has(id)) return modules.get(id);
    assert.ok(!factories.has(id), `entry sequence: ${id}`);
    externals.add(id);
    return {};
  }
  const shapes = {};
  for (const [id, factory] of factories) {
    const mod = factory(load);
    modules.set(id, mod);
    shapes[id] = { exports: Object.keys(mod).sort(), inject: mod.inject };
  }
  const children = [];
  modules.get('@duiba/dsh-web-enterprise').apply({ plugin(child) {
    children.push([...modules].find(([, value]) => child === value)[0]);
  } });
  assert.deepEqual(children, [...factories.keys()].slice(0, 3));
  factories.get('@duiba/dsh-client-ui-enterprise')(load);
  assert.equal(styles.size, 6);
  const remotes = modules.get('@duiba/dsh-api-enterprise-remotes');
  const descriptors = [], lifecycle = [];
  const dispose = await remotes.apply({ remote: { async $mount(group) {
    descriptors.push(group);
    return () => lifecycle.push(group.package);
  } } });
  await dispose();
  assert.deepEqual(lifecycle, descriptors.map(item => item.package).reverse());
  await assert.rejects(remotes.apply({ remote: { async $mount(group) {
    if (group === descriptors[1]) throw new Error('unavailable');
    return () => lifecycle.push(group.package);
  } } }), /unavailable/);
  assert.equal(lifecycle[2], descriptors[0].package);
  const codecs = JSON.parse(JSON.stringify(descriptors, (key, value) => key === 'create' ? grammar(value()) : value));
  return json({ order: [...factories.keys()], shapes, children, externals: [...externals].sort(), styles: [...styles], codecs });
}
const after = text(join(candidate, 'lib/client.js'));
for (const notice of ['DeepSeek.LICENSE', 'node_modules/zod/LICENSE']) {
  assert.ok(after.includes(text(join(buildRoot, notice)).trim()), notice);
}
assert.doesNotMatch(after, /sourceMappingURL=|\/Users\//);
assert.deepEqual(await browser(candidate), await browser(reference));
console.log('Host exports, external modules, browser factories, codecs, reverse disposal and exact styles match');
