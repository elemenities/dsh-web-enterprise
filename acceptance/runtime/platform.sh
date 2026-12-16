# Sourced by the isolated acceptance and recovery runners. Select the host
# binary separately from the Linux-only worker driver. No user-provided URLs.
select_platform() {
  case "$1" in
    'Linux x86_64')
      node_package=node-linux-x64
      chromium_build=linux
      chromium_sha=5ad70cf662e7090354edbe84e1a01ac531fd217f37f5001f0d2efbe0d152b396
      chromium_exe=chrome-linux/chrome ;;
    'Darwin arm64'|'Darwin x86_64')
      # A translated shell reports x86_64 on Apple Silicon. Never certify
      # that as native Intel, or install x86 tools in an ARM fixture.
      if [[ $1 == 'Darwin arm64' || $(/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null) == 1 ]]; then
        node_package=node-darwin-arm64
        darwin_sha=aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735
        chromium_build=mac-arm64
        chromium_sha=bb13e2bab465de3305277559395805c19ef8f221420e9a7d830a149c8e4d9e3d
      else
        node_package=node-darwin-x64
        darwin_sha=82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f
        chromium_build=mac
        chromium_sha=f58d0f3f3d6b4bb60da79f992ad36ba5fa4ae768cd7d4d2ace06d48a9acdf4e9
      fi
      chromium_exe=chrome-mac/Chromium.app/Contents/MacOS/Chromium ;;
    *) echo 'Requires Linux x64 or macOS arm64/x64.' >&2; return 1 ;;
  esac
}

verify_sha256() {
  if command -v sha256sum >/dev/null; then
    printf '%s  %s\n' "$1" "$2" | sha256sum -c -
  else
    printf '%s  %s\n' "$1" "$2" | shasum -a 256 -c -
  fi
}

install_chromium() {
  local archive="$ROOT/tmp/chromium.zip"
  curl -qfsSL --max-time 240 "https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/1194/chromium-$chromium_build.zip" -o "$archive"
  verify_sha256 "$chromium_sha" "$archive"
  unzip -q "$archive" -d "$ROOT/chrome"
  export RC1_CHROMIUM="$ROOT/chrome/$chromium_exe"
  [[ -x $RC1_CHROMIUM ]]
}
