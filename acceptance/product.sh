#!/usr/bin/env bash
# Build and exercise the opt-in profile without touching an operator's DSH home.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ ! ${1-} =~ ^(build|identity|api|shell|chat|admin|projects|temporary|release)$ || $# -gt 2 || ( $# == 2 && ( -z $2 || -e $2 || -L $2 ) ) ]]; then
  echo 'usage: bash acceptance/product.sh {build|identity|api|shell|chat|admin|projects|temporary|release} [new-output-directory]' >&2
  exit 2
fi
# Only the explicit, digest-checked source export enters the compiler. Ignore
# unrelated changes (in particular, never stage the legacy checkout's lib/).
git diff --quiet HEAD -- acceptance/runtime || {
  echo 'Runtime inputs must be clean.' >&2
  exit 1
}
stage=$1
if [[ $stage == release ]]; then
  case "$(uname -sm)" in
    'Linux x86_64') stage=temporary ;;
    'Darwin arm64'|'Darwin x86_64')
      stage=identity
      echo 'Native identity qualification only; isolated workers BLOCKED on macOS.' ;;
    *) echo 'Unsupported qualification host.' >&2; exit 2 ;;
  esac
fi
docker_cli=
if [[ $stage != build && $stage != identity ]]; then
  source compatibility/worker-host.sh
  docker_cli=$(realpath "$(type -P docker)")
  [[ -x $docker_cli && -x /usr/bin/setfacl && $(id -u) != 0 && $(id -u) != 41001 ]]
fi
root=$(mktemp -d /tmp/dsh-product.XXXXXXXXXX)
root=$(cd "$root" && pwd -P)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root"/{home,dsh,agents,config,data,cache,state,tmp,pnpm,work,runtime}
node_dir=$(dirname "$(node -p 'process.execPath')")
npm_dir=$(dirname "$(type -P npm)")
gate() {
  local label=$1 rc=0
  shift
  "$@" || rc=$?
  printf 'exit=%d %s\n' "$rc" "$label" | tee -a "$root/stages.txt"
  return "$rc"
}
gate "installed $stage" env -i STAGE="$stage" REQUEST="$1" ROOT="$root" HOME="$root/home" DSH_HOME="$root/dsh" DSH_AGENTS_HOME="$root/agents" DSH_TELEMETRY_DISABLED=1 \
  DSH_ENTERPRISE_DOCKER="$docker_cli" \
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
if [[ $STAGE == projects || $STAGE == temporary ]]; then
  cp "$repo"/acceptance/product-{projects,vault}.mjs .
fi
if [[ $STAGE == admin || $STAGE == projects || $STAGE == temporary ]]; then
  cp "$repo"/acceptance/product-{admin,migration}.mjs .
fi
if [[ $STAGE == temporary ]]; then
  cp "$repo"/acceptance/product-{temporary,temporary-browser,temporary-sinks}.mjs .
  cp "$repo/compatibility/m27/inspect.mjs" inspect.mjs
  if [[ $REQUEST == release ]]; then cp "$repo/acceptance/product-checkpoint.mjs" .; fi
fi
if [[ $STAGE =~ ^(chat|admin|projects|temporary)$ ]]; then
  cp "$repo"/acceptance/product-{history,reconnect,recovery}.mjs .
fi
if [[ $STAGE =~ ^(shell|chat|admin|projects|temporary)$ ]]; then
  cp "$repo/acceptance/product-shell.mjs" .
fi
if [[ $STAGE != build && $STAGE != identity ]]; then
  cp "$repo"/acceptance/product-{api,projection.test}.mjs "$repo/compatibility/m24/fixture.mjs" .
  export DSH_ENTERPRISE_MODULES="$ROOT/runtime/node_modules" DSH_ENTERPRISE_TEST_MODEL="$ROOT/runtime/fixture.mjs"
  chmod -R a+rX "$DSH_ENTERPRISE_MODULES" "$ROOT/node/node_modules/node-linux-x64/bin/node"
  FIXTURE_IMAGE=$(node -p "require('$repo/compatibility/supported-versions.json').privateExecutionExperiment.image")
  [[ $FIXTURE_IMAGE =~ ^ubuntu@sha256:[a-f0-9]{64}$ ]]
  export FIXTURE_IMAGE
  node --test product-projection.test.mjs
fi
if [[ $STAGE != build ]]; then
  cp "$repo"/acceptance/product-{identity,policy.test}.mjs "$repo/compatibility/m25/issuer.mjs" .
  node --test product-policy.test.mjs
  install_chromium
  printf '[req]\ndistinguished_name=dn\n[dn]\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n' > "$ROOT/tls.cnf"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -config "$ROOT/tls.cnf" -extensions ext \
    -keyout "$ROOT/key.pem" -out "$ROOT/cert.pem" 2>/dev/null
  export NODE_EXTRA_CA_CERTS="$ROOT/cert.pem" NODE_OPTIONS=--dns-result-order=ipv4first
fi
node product-boot.mjs a/*.tgz b/*.tgz
if [[ $REQUEST == release ]]; then
  CHROMIUM_SHA="$chromium_sha" node "$repo/acceptance/product-receipt.mjs"
fi
BUILD
if [[ $1 == release ]]; then
  # The installed run is cumulative. Keep legacy and maintenance evidence
  # separate; never automate an attended gate or infer approval from exit 0.
  gate 'node compatibility/m29/parent.mjs' node compatibility/m29/parent.mjs
  gate 'node compatibility/m29/runtime.mjs' node compatibility/m29/runtime.mjs
  gate 'bash acceptance/rc1-release.sh --smoke' bash acceptance/rc1-release.sh --smoke
  gate 'bash recovery/verify.sh' bash recovery/verify.sh
  echo 'HOLD: machine checks only; no human acceptance or release authorization.'
fi
if [[ $# == 2 ]]; then
  mkdir -- "$2"
  cp -- "$root"/runtime/a/*.tgz "$root/runtime/profile.json" "$2/"
  if [[ $stage =~ ^(shell|chat|admin|projects|temporary)$ ]]; then cp -- "$root"/runtime/stillroom-*.png "$2/"; fi
  if [[ $1 == release ]]; then cp -- "$root/runtime/receipt.json" "$root/stages.txt" "$2/"; fi
fi
