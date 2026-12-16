#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# -eq 0 || ( $# -eq 1 && $1 == --attended && -t 0 ) ]]
source acceptance/runtime/platform.sh
select_platform "$(uname -sm)"
verify_sha256 a641b63ddfe0880e873677ee1c9ef07b8e5003780a2081d926f0f891de48c2c2 recovery/package-lock.json
verify_sha256 ba82ef6dcf609cec0bef523d1339243151639632176c410d158aa956a54d7f71 recovery/profile/package.json
reference=e3af57591cbadf5fd79ddaa59067db6f7caa04a7
root=$(mktemp -d /tmp/dsh-recovery.XXXXXXXXXX)
root=$(cd "$root" && pwd -P)
# Restore write access only for cleanup of frozen fixture directories.
trap 'find "$root/work" -type d -exec chmod u+w {} +; rm -rf -- "$root"' EXIT
mkdir -p "$root"/{home,dsh,agents,config,data,cache,state,tmp,pnpm,work,runtime/{reference/package,a,b}}
git archive "$reference" -- lib src README.md package.json cordis.patch.yml | tar xf - -C "$root/runtime/reference/package"
(
  cd "$root/runtime/reference/package"
  # Preserve the historical sorted sha256sum inventory format on BSD too.
  node --input-type=module <<'INVENTORY'
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
const hash = createHash('sha256');
for (const file of readdirSync('.', { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => relative('.', join(entry.parentPath, entry.name))).sort()) {
  hash.update(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${file}\n`);
}
if (hash.digest('hex') !== 'da0d5df907187206408700a5c9608db757a58fd858d51159d411e780b19656ea') throw new Error('reference drift');
INVENTORY
)
# Only the launcher and npm are inherited. Never run against the caller's home.
node_dir=$(dirname "$(node -p 'process.execPath')")
npm_dir=$(dirname "$(type -P npm)")
env -i HOME="$root/home" DSH_HOME="$root/dsh" DSH_AGENTS_HOME="$root/agents" DSH_TELEMETRY_DISABLED=1 \
  XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_STATE_HOME="$root/state" XDG_CACHE_HOME="$root/cache" \
  TMPDIR="$root/tmp" npm_config_cache="$root/cache/npm" PNPM_HOME="$root/pnpm" PLAYWRIGHT_BROWSERS_PATH="$root/browsers" \
  ROOT="$root" PATH="$npm_dir:$node_dir:/usr/bin:/bin" CLI="$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  PLUGIN="$root/runtime/check" bash -euo pipefail <<'CHECK'
repo=$PWD
source "$repo/acceptance/runtime/prepare.sh"
export PATH="$ROOT/runtime/node_modules/.bin:$PATH"
for id in a b; do
  mkdir -p "$id/source/recovery"
  cp -R "$repo"/{package.json,README.md,cordis.patch.yml,src} "$id/source/"
  cp -R "$repo"/recovery/{package*.json,tsconfig.json,build.mjs,DeepSeek.LICENSE,host,browser,core,index.ts} "$id/source/recovery/"
  (cd "$id/source/recovery" && npm ci "${opts[@]}" && npm run build -- "$ROOT/runtime/$id/package")
done
artifacts=()
for id in reference a b; do
  (cd "$id/package" && npm pack --ignore-scripts --json --pack-destination .. > ../pack.json)
  artifacts+=("$PWD/$id/$(node -p "require('./$id/pack.json')[0].filename")")
done
cmp "${artifacts[1]}" "${artifacts[2]}"
diff -qr a/package b/package
node --input-type=module - "$repo/compatibility/supported-versions.json" "${artifacts[@]}" <<'PACKS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const [manifest, reference, ...candidates] = process.argv.slice(2);
const { rollback, sourceRecovery } = JSON.parse(readFileSync(manifest));
const integrity = file => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
assert.equal(integrity(reference), rollback.verifiedArtifact);
for (const file of candidates) assert.equal(integrity(file), sourceRecovery.packedPluginIntegrity);
console.log('Pinned reference and both candidate tarball digests matched');
PACKS
for id in reference a; do
  cp -R "$repo"/{acceptance,test} "$id/package/"
done
node "$repo/recovery/compare.mjs" reference/package a/package reference/pack.json a/pack.json a/source/recovery
for id in reference a; do
  (cd "$id/package" && node --test --test-reporter=spec test/{admission,auth-smoke,smoke,stream-access,fetch-access,unary-coverage,direct-coverage,release-gate}.test.mjs > ../focused.log) || {
    grep -E '^✖|^test at|Error:' "$id/focused.log" | head -30; exit 1;
  }
  tail -9 "$id/focused.log"
  grep -qx 'ℹ skipped 0' "$id/focused.log"
done
node "$repo/recovery/profile.mjs" "${artifacts[@]}"
cp -R a/package "$PLUGIN"
cd "$PLUGIN"
node acceptance/rc1-unary-release.mjs
node acceptance/rc1-direct-release.mjs
install_chromium
node --test --test-reporter=spec acceptance/rc1.mjs
CHECK
if [[ ${1-} == --attended ]]; then
  cd "$root/runtime/check"
  bash acceptance/rc1-release.sh
fi
