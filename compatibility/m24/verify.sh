#!/usr/bin/env bash
source "$(dirname "$0")/../prepare-rc1.sh"
env -i M24_ROOT="$root" PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
  "$node_bin" --test --test-reporter=spec compatibility/m24/*.test.mjs
