#!/usr/bin/env bash
source "$(dirname "$0")/../prepare-rc1.sh"
lab="$root/runtime/lab"
mkdir -p "$lab/reference/lib"
cp -R compatibility/{m24,m25,m26,m27,m28} "$lab/"
cp -R lib/core lib/host "$lab/reference/lib/"
cp package.json "$lab/reference/"
env -i HOME="$root/home" PATH="$(dirname "$node_bin"):$root/node/node_modules/.bin:$PATH" npm_config_cache="$root/cache" \
  npm ci --prefix "$lab/m25" --ignore-scripts --no-audit --no-fund
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
  -keyout "$root/key.pem" -out "$root/cert.pem" 2>/dev/null
tests=("$lab"/m25/*.test.mjs)
case ${1:-} in
  --projects) tests+=("$lab"/m26/*.test.mjs) ;;
  --temporary) tests+=("$lab"/m26/*.test.mjs "$lab"/m27/*.test.mjs) ;;
  --management) tests+=("$lab"/m{26,27,28}/*.test.mjs) ;;
  '') ;;
  *) echo 'usage: verify.sh [--projects|--temporary|--management]' >&2; exit 2 ;;
esac
env -i M24_ROOT="$root" PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
  M25_KEY="$root/key.pem" M25_CERT="$root/cert.pem" NODE_EXTRA_CA_CERTS="$root/cert.pem" \
  "$node_bin" --dns-result-order=ipv4first --test --test-reporter=spec --test-concurrency=2 "${tests[@]}"
