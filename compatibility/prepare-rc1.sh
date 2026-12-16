#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source compatibility/worker-host.sh
printf '%s  /lib/x86_64-linux-gnu/libatomic.so.1\n' 9bd2dc39e733d8c43d3175e5737b8c4cb14436955ebd2bc32478181aee101323 | sha256sum -c -
root=$(mktemp -d /tmp/dsh-private-rc1.XXXXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root"/{home,tmp,work,runtime,cache}
# Use the same reviewed artifact graph as M23; never inherit a user DSH home,
# npm settings, cloud credentials, Docker context or proxy from the operator.
env -i ROOT="$root" HOME="$root/home" PATH="$PATH" TMPDIR="$root/tmp" npm_config_cache="$root/cache" bash -euo pipefail <<'SETUP'
source "$PWD/acceptance/runtime/prepare.sh"
chmod -R a+rX "$ROOT/runtime" "$ROOT/node/node_modules/node-linux-x64/bin/node"
SETUP
node_bin="$root/node/node_modules/node-linux-x64/bin/node"
