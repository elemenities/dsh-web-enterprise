#!/usr/bin/env bash
# Private Linux x64 runner only. Do not log raw test, browser or Docker output.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
source compatibility/worker-host.sh
[[ $# == 0 && $(id -u) != 0 ]]
for bin in docker openssl setfacl npm node curl sha256sum; do command -v "$bin" >/dev/null; done
lab_chrome --rehearsal
image=$(node -p 'require("./compatibility/supported-versions.json").privateExecutionExperiment.image')
[[ $image =~ ^ubuntu@sha256:[a-f0-9]{64}$ ]]
# Docker's local config ID need not equal the registry manifest digest.
# Inspect by immutable reference and require the verified worker platform.
inspected=$(docker --host unix:///var/run/docker.sock image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
[[ $inspected == linux/amd64 ]] || { echo 'Unexpected worker architecture' >&2; exit 1; }
printf 'Worker: %s %s\n' "$inspected" "$image"
node compatibility/m29/runtime.mjs
log=$(mktemp /tmp/dsh-rehearsal.XXXXXXXXXX)
trap 'rm -f -- "$log"' EXIT
# A receipt identifies the actual files tested, not just HEAD. Include the
# harness and all browser/worker inputs; exclude reports and temporary homes.
inputs() {
  {
    node -p 'require("./compatibility/supported-versions.json").privateExecutionExperiment.image'
    find compatibility/m{24,25,26,27,28,29} compatibility/{prepare-rc1,worker-host}.sh acceptance/runtime package.json lib/core lib/host \
      -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
  } | sha256sum | cut -d' ' -f1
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
