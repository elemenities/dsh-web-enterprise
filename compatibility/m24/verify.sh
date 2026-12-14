#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
printf '%s  /lib/x86_64-linux-gnu/libatomic.so.1\n' 9bd2dc39e733d8c43d3175e5737b8c4cb14436955ebd2bc32478181aee101323 | sha256sum -c -
root=$(mktemp -d /tmp/dsh-m24.XXXXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root"/{home,tmp,work,runtime,cache}
# Use the same reviewed artifact graph as M23; never inherit a user DSH home,
# npm settings, cloud credentials, Docker context or proxy from the operator.
env -i ROOT="$root" HOME="$root/home" PATH="$PATH" TMPDIR="$root/tmp" npm_config_cache="$root/cache" bash -euo pipefail <<'SETUP'
cd "$ROOT/work"
opts=(--ignore-scripts --no-audit --no-fund)
npm install "${opts[@]}" --prefix "$ROOT/node" --save-exact node-linux-x64@26.13.1 npm@11.13.0
node <<'TOOLS'
const { packages } = require(process.env.ROOT + '/node/package-lock.json');
const assert = require('node:assert/strict');
assert.equal(packages['node_modules/node-linux-x64'].integrity, 'sha512-PCkqT4dt05O59VMEPf1K1gG5wNuTom335o1D+603YoLJ/sZvofq3CzKZKmaaNjAImwYtBQH7twPwXYM0nViCXQ==');
assert.equal(packages['node_modules/npm'].integrity, 'sha512-cRmhaghDWA1lFgl3Ug4/VxDJdPBK/U+tNtnrl9kXunFqhWw1x4xL5txkNn7qzPuVfvXOmXyjHpMwsuk2uisbkg==');
TOOLS
export PATH="$ROOT/node/node_modules/node-linux-x64/bin:$ROOT/node/node_modules/.bin:$PATH"
cd "$ROOT/runtime"
npm install "${opts[@]}" --package-lock-only --save-exact @deepseek-ai/dsh@0.3.0-rc.1 pnpm@11.28.5 ws@8.21.3 playwright@1.56.1
printf '%s  package-lock.json\n' 0aabba825851ee5c640a1e8d4729129a9101e74743080d53be03739c8ba564ea | sha256sum -c -
npm ci "${opts[@]}"
chmod -R a+rX "$ROOT/runtime" "$ROOT/node/node_modules/node-linux-x64/bin/node"
SETUP
env -i M24_ROOT="$root" PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
  "$root/node/node_modules/node-linux-x64/bin/node" --test --test-reporter=spec compatibility/m24/*.test.mjs
