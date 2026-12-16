# Source only from a verifier's empty, isolated fixture environment. Leave
# cwd in the staged runtime; never run npm ci inside the checkout.
set -euo pipefail
inputs=$(dirname "${BASH_SOURCE[0]}")
[[ $inputs == /* && $ROOT =~ ^(/private)?/tmp/dsh-[[:alnum:]._-]+$ && -d $ROOT/work && -d $ROOT/runtime ]]
source "$inputs/platform.sh"
select_platform "$(uname -sm)"
cd "$ROOT/work"
opts=(--ignore-scripts --no-audit --no-fund)
tools=(npm@11.13.0)
if [[ $node_package == node-linux-x64 ]]; then
  tools+=(node-linux-x64@26.13.1)
fi
npm install "${opts[@]}" --prefix "$ROOT/node" --save-exact "${tools[@]}"
node - "$node_package" <<'TOOLS'
const { packages } = require(process.env.ROOT + '/node/package-lock.json');
const assert = require('node:assert/strict');
if (process.argv[2] === 'node-linux-x64') {
  assert.equal(packages['node_modules/node-linux-x64'].integrity, 'sha512-PCkqT4dt05O59VMEPf1K1gG5wNuTom335o1D+603YoLJ/sZvofq3CzKZKmaaNjAImwYtBQH7twPwXYM0nViCXQ==');
}
assert.equal(packages['node_modules/npm'].integrity, 'sha512-cRmhaghDWA1lFgl3Ug4/VxDJdPBK/U+tNtnrl9kXunFqhWw1x4xL5txkNn7qzPuVfvXOmXyjHpMwsuk2uisbkg==');
TOOLS
node_dir="$ROOT/node/node_modules/$node_package"
if [[ $node_package == node-darwin-* ]]; then
  # The npm node-darwin-arm64 package does not publish this version.
  dist="node-v26.13.1-${node_package#node-}"
  curl -qfsSL --max-time 180 "https://nodejs.org/dist/v26.13.1/$dist.tar.gz" -o "$ROOT/tmp/node.tar.gz"
  verify_sha256 "$darwin_sha" "$ROOT/tmp/node.tar.gz"
  mkdir "$node_dir"
  tar -xzf "$ROOT/tmp/node.tar.gz" -C "$node_dir" --strip-components 1 "$dist/bin/node"
fi
export PATH="$node_dir/bin:$ROOT/node/node_modules/.bin:$PATH"
[[ $(node -p '"node-"+process.platform+"-"+process.arch') == "$node_package" ]]
[[ $(node --version) == v26.13.1 && $(npm --version) == 11.13.0 ]]
cd "$ROOT/runtime"
cp "$inputs"/{package.json,package-lock.json} .
verify_sha256 3febac9f4c0508525dd90585c77fefc9f88194420461572c5c30fbe35a014cd5 package.json
verify_sha256 0aabba825851ee5c640a1e8d4729129a9101e74743080d53be03739c8ba564ea package-lock.json
npm ci "${opts[@]}"
