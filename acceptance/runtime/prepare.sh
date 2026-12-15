# Source only from a verifier's empty, isolated fixture environment. Leave
# cwd in the staged runtime; never run npm ci inside the checkout.
set -euo pipefail
inputs=$(dirname "${BASH_SOURCE[0]}")
[[ $inputs == /* && $ROOT == /tmp/dsh-* && -d $ROOT/work && -d $ROOT/runtime ]]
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
[[ $(node --version) == v26.13.1 && $(npm --version) == 11.13.0 ]]
cd "$ROOT/runtime"
cp "$inputs"/{package.json,package-lock.json} .
printf '%s  package.json\n' 3febac9f4c0508525dd90585c77fefc9f88194420461572c5c30fbe35a014cd5 | sha256sum -c -
printf '%s  package-lock.json\n' 0aabba825851ee5c640a1e8d4729129a9101e74743080d53be03739c8ba564ea | sha256sum -c -
npm ci "${opts[@]}"
