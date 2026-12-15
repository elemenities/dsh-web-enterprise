#!/usr/bin/env bash
# Private Linux x64 runner only. Do not log raw test, browser or Docker output.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
[[ $# == 0 && $(uname -sm) == 'Linux x86_64' && $(id -u) != 0 ]]
for bin in docker openssl setfacl npm node curl; do command -v "$bin" >/dev/null; done
printf '%s  /opt/google/chrome/chrome\n' 2f9b270923b1322fa008897d66ec1cafe8682f2034218ee96614352e3b3ed944 | sha256sum -c -
image=$(node -p 'require("./compatibility/supported-versions.json").privateExecutionExperiment.image')
[[ $image =~ ^ubuntu@sha256:[a-f0-9]{64}$ ]]
docker --host unix:///var/run/docker.sock image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' "$image"
node compatibility/m29/runtime.mjs
log=$(mktemp /tmp/dsh-rehearsal.XXXXXXXXXX)
trap 'rm -f -- "$log"' EXIT
# A receipt identifies the actual files tested, not just HEAD. Include the
# harness and all browser/worker inputs; exclude reports and temporary homes.
inputs() {
  find compatibility/m{24,25,26,27,28,29} compatibility/prepare-rc1.sh acceptance/runtime package.json lib/core lib/host \
    -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1
}
receipt=$(inputs)
if ! bash compatibility/m25/verify.sh --rehearsal >"$log" 2>&1; then
  grep -E '^(✖ |ℹ (tests|pass|fail|cancelled|skipped) )' "$log" | cut -c1-140 >&2 || :
  echo 'Private rehearsal failed; rerun the lab command in isolation for diagnostics.' >&2
  exit 1
fi
[[ $(inputs) == "$receipt" ]]
[[ $(grep -cx 'ℹ skipped 0' "$log") == 2 ]]
grep -E '^ℹ (tests |pass |fail |cancelled |skipped |duration_ms |Browser |M29 |\{"variant":)' "$log"
printf 'Private lab input SHA-256 %s\n' "$receipt"
