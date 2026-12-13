#!/usr/bin/env bash
set -eu
umask 077

ROOT=
cleanup() {
  trap '' HUP INT TERM
  if [[ -n $ROOT ]]; then
    rm -rf -- "$ROOT" 2>/dev/null || :
  fi
}

# Keep even bootstrap failures private. No setup status can mean HOLD.
exec 3>&2 2>/dev/null
trap 'cleanup; printf "ERROR setup\n" >&3; exit 1' EXIT
trap 'exit 1' HUP INT TERM
[[ $# -eq 0 && -t 0 && ${BASH_SOURCE[0]} -ef acceptance/rc1-release.sh ]]
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]]
for input in package.json cordis.patch.yml README.md lib src test acceptance/rc1-release.mjs; do
  [[ -e $input ]]
done
CHECKOUT=$(pwd -P)
node_bin=$(env -i PATH="$PATH" node -p 'process.execPath')
node_dir=$(dirname "$node_bin")
PATH="$node_dir:/usr/bin:/bin"
for tool in env bash node npm curl unzip mktemp mkdir cp rm; do
  type -P "$tool" >/dev/null
done

ROOT=$(mktemp -d /tmp/dsh-rc1.XXXXXXXXXX)
mkdir -p "$ROOT"/{home,dsh,agents,config,data,cache,state,tmp,pnpm,work,runtime}
clean=(
  env -i ROOT="$ROOT" PLUGIN="$ROOT/runtime/check" HOME="$ROOT/home" PATH="$PATH"
  DSH_HOME="$ROOT/dsh" DSH_AGENTS_HOME="$ROOT/agents" DSH_TELEMETRY_DISABLED=1
  XDG_CONFIG_HOME="$ROOT/config" XDG_DATA_HOME="$ROOT/data" XDG_CACHE_HOME="$ROOT/cache" XDG_STATE_HOME="$ROOT/state"
  TMPDIR="$ROOT/tmp" npm_config_cache="$ROOT/cache/npm" PNPM_HOME="$ROOT/pnpm" PLAYWRIGHT_BROWSERS_PATH="$ROOT/browsers"
)

mkdir "$ROOT/runtime/check"
cp -R "$CHECKOUT"/{package.json,cordis.patch.yml,README.md,lib,src,test,acceptance} "$ROOT/runtime/check/"
"${clean[@]}" bash -eu 3>&- >"$ROOT/setup.log" 2>&1 <<'SETUP'
cd "$ROOT/work"
npm install --prefix "$ROOT/node" --ignore-scripts --no-audit --no-fund --save-exact node-linux-x64@26.13.1
export PATH="$ROOT/node/node_modules/node-linux-x64/bin:$PATH"
npm install --prefix "$ROOT/runtime" --no-audit --no-fund --save-exact \
  @deepseek-ai/dsh@0.3.0-rc.1 pnpm@11.28.5 ws@8.21.3 playwright@1.56.1
curl -fsSL https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/1194/chromium-linux.zip -o "$ROOT/tmp/chromium.zip"
unzip -q "$ROOT/tmp/chromium.zip" -d "$ROOT/chrome"
SETUP

cd "$ROOT/runtime/check"
[[ -x $ROOT/node/node_modules/node-linux-x64/bin/node ]]
# Only the driver inherits the terminal for review and owns the decision.
trap cleanup EXIT
exec 2>&3 3>&-
status=0
"${clean[@]}" \
  PATH="$ROOT/runtime/node_modules/.bin:$ROOT/node/node_modules/node-linux-x64/bin:$node_dir:/usr/bin:/bin" \
  RC1_CHROMIUM="$ROOT/chrome/chrome-linux/chrome" \
  CLI="$ROOT/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  "$ROOT/node/node_modules/node-linux-x64/bin/node" acceptance/rc1-release.mjs || status=$?
case $status in
  0|2) exit "$status" ;;
  *) exit 1 ;;
esac
