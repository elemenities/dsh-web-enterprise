# The private driver requires Linux process accounting, ACLs and cgroups.
if [[ $(uname -sm) != 'Linux x86_64' ]]; then
  echo 'Use a dedicated Linux x64 host for isolated workers. For native Mac login run: bash acceptance/rc1-release.sh --smoke' >&2
  exit 1
fi

# Launch the verified binary directly, not a distribution shell wrapper.
# Only the private rehearsal requires the exact reviewed Chrome build.
lab_chrome() {
  local chrome=${CHROME_PATH:-/opt/google/chrome/chrome}
  [[ $chrome == /* && -f $chrome && -x $chrome ]] || { echo 'CHROME_PATH must name an absolute executable file' >&2; exit 2; }
  CHROME_PATH=$(readlink -f "$chrome")
  if [[ ${1-} == --rehearsal ]]; then
    [[ $(sha256sum < "$CHROME_PATH") == '2f9b270923b1322fa008897d66ec1cafe8682f2034218ee96614352e3b3ed944  -' ]] ||
      { echo 'Chrome executable checksum mismatch' >&2; exit 1; }
  fi
  export CHROME_PATH
}
