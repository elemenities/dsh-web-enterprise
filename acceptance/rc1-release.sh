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
[[ ${BASH_SOURCE[0]} -ef acceptance/rc1-release.sh ]]
[[ ( $# -eq 0 && -t 0 ) || ( $# -eq 1 && $1 == --smoke ) ]]
source acceptance/runtime/platform.sh
select_platform "$(uname -sm)"
for input in package.json cordis.patch.yml README.md lib src test acceptance/rc1-release.mjs; do
  [[ -e $input ]]
done
CHECKOUT=$(pwd -P)
node_bin=$(env -i PATH="$PATH" node -p 'process.execPath')
node_dir=$(dirname "$node_bin")
npm_dir=$(dirname "$(type -P npm)")
PATH="$npm_dir:$node_dir:/usr/bin:/bin"
for tool in env bash node npm curl unzip tar mktemp mkdir cp rm; do
  type -P "$tool" >/dev/null
done

ROOT=$(mktemp -d /tmp/dsh-rc1.XXXXXXXXXX)
ROOT=$(cd "$ROOT" && pwd -P)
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
source "$PLUGIN/acceptance/runtime/prepare.sh"
install_chromium
SETUP

cd "$ROOT/runtime/check"
runtime_node="$ROOT/node/node_modules/$node_package/bin/node"
[[ -x $runtime_node && -x $ROOT/chrome/$chromium_exe ]]
# Only the driver inherits the terminal for review and owns the decision.
trap cleanup EXIT
exec 2>&3 3>&-
clean+=(
  PATH="$ROOT/runtime/node_modules/.bin:${runtime_node%/*}:$ROOT/node/node_modules/.bin:$node_dir:/usr/bin:/bin"
  RC1_CHROMIUM="$ROOT/chrome/$chromium_exe"
  CLI="$ROOT/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js"
)
if [[ ${1-} == --smoke ]]; then
  "${clean[@]}" RC1_LOGIN_SMOKE=1 "$runtime_node" --test --test-reporter=spec acceptance/rc1.mjs
  exit 0
fi
status=0
"${clean[@]}" "$runtime_node" acceptance/rc1-release.mjs || status=$?
case $status in
  0|2) exit "$status" ;;
  *) exit 1 ;;
esac
