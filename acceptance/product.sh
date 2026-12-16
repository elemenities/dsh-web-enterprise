#!/usr/bin/env bash
# Build and exercise the opt-in profile without touching an operator's DSH home.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ ${1-} != build || $# -gt 2 || ( $# == 2 && ( -z $2 || -e $2 || -L $2 ) ) ]]; then
  echo 'usage: bash acceptance/product.sh build [new-output-directory]' >&2
  exit 2
fi
# Only the explicit, digest-checked source export enters the compiler. Ignore
# unrelated changes (in particular, never stage the legacy checkout's lib/).
git diff --quiet HEAD -- packages/build packages/enterprise plugins/server profiles/enterprise acceptance/runtime || {
  echo 'Product build inputs must be clean.' >&2
  exit 1
}
root=$(mktemp -d /tmp/dsh-product.XXXXXXXXXX)
root=$(cd "$root" && pwd -P)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root"/{home,dsh,agents,config,data,cache,state,tmp,pnpm,work,runtime}
node_dir=$(dirname "$(node -p 'process.execPath')")
npm_dir=$(dirname "$(type -P npm)")
env -i ROOT="$root" HOME="$root/home" DSH_HOME="$root/dsh" DSH_AGENTS_HOME="$root/agents" DSH_TELEMETRY_DISABLED=1 \
  XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_STATE_HOME="$root/state" XDG_CACHE_HOME="$root/cache" \
  TMPDIR="$root/tmp" npm_config_cache="$root/cache/npm" PNPM_HOME="$root/pnpm" PATH="$npm_dir:$node_dir:/usr/bin:/bin:/usr/sbin" \
  CLI="$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" bash -euo pipefail <<'BUILD'
repo=$PWD
command -v lsof >/dev/null || { echo 'lsof is required to verify the listener.' >&2; exit 1; }
source "$repo/acceptance/runtime/prepare.sh"
export PATH="$ROOT/runtime/node_modules/.bin:$PATH"
node "$repo/acceptance/product-build.mjs"
diff -qr a/package b/package
cmp a/*.tgz b/*.tgz
cp "$repo"/acceptance/product-{boot,probes}.mjs .
node product-boot.mjs a/*.tgz b/*.tgz
BUILD
if [[ $# == 2 ]]; then
  mkdir -- "$2"
  cp -- "$root"/runtime/a/*.tgz "$root/runtime/profile.json" "$2/"
fi
