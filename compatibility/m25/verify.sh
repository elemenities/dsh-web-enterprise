#!/usr/bin/env bash
source "$(dirname "$0")/../prepare-rc1.sh"
lab_chrome "${1-}"
printf '%s  compatibility/m25/package-lock.json\n' 55c7500da1d133cf3c631a3f7e3c32f07fa6b905dd8f2660ab50d22e126c04ae | sha256sum -c -
lab="$root/runtime/lab"
mkdir -p "$lab/reference/lib"
cp -R compatibility/{m24,m25,m26,m27,m28} "$lab/"
# The staged worker uses the same image pin as the preflight.
cp compatibility/supported-versions.json "$lab/"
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
  --rehearsal)
    cp -R compatibility/m29 "$lab/"
    tests+=( "$lab"/m{26,27,28,29}/*.test.mjs )
    # M24's legacy migration reads the shipped provider relative to the checkout.
    env -i M24_ROOT="$root" PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
      "$node_bin" --test --test-reporter=spec --test-concurrency=2 compatibility/m24/*.test.mjs
    ;;
  '') ;;
  *) echo 'usage: verify.sh [--projects|--temporary|--management|--rehearsal]' >&2; exit 2 ;;
esac
env -i M24_ROOT="$root" PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
  M25_KEY="$root/key.pem" M25_CERT="$root/cert.pem" NODE_EXTRA_CA_CERTS="$root/cert.pem" CHROME_PATH="$CHROME_PATH" \
  "$node_bin" --dns-result-order=ipv4first --test --test-reporter=spec --test-concurrency=2 "${tests[@]}"
