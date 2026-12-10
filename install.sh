#!/bin/sh
set -eu

REPO="await-ovo/tic80-tui"
INSTALL_DIR="${TIC80_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/tic80-tui}"
BIN_DIR="${TIC80_BIN_DIR:-$HOME/.local/bin}"
VERSION="${TIC80_VERSION:-latest}"

fail() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"
}

need_cmd curl
need_cmd tar

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"

case "$OS_RAW" in
  Darwin) OS="darwin" ;;
  Linux)  OS="linux" ;;
  *)      fail "unsupported operating system: $OS_RAW (macOS and Linux only)" ;;
esac

case "$ARCH_RAW" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64)  ARCH="x64" ;;
  *)             fail "unsupported CPU architecture: $ARCH_RAW (arm64 and x64 only)" ;;
esac

TARGET="${OS}-${ARCH}"
ARCHIVE="tic80-tui-${TARGET}.tar.gz"

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

printf 'Downloading tic80-tui (%s)...\n' "$TARGET"
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}" \
  || fail "failed to download ${BASE_URL}/${ARCHIVE}"

if curl -fsSL "${BASE_URL}/checksums.txt" -o "${TMP_DIR}/checksums.txt" 2>/dev/null; then
  EXPECTED="$(awk -v file="$ARCHIVE" '$2 == file { print $1; exit }' "${TMP_DIR}/checksums.txt")"
  if [ -n "$EXPECTED" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL="$(sha256sum "${TMP_DIR}/${ARCHIVE}" | awk '{ print $1 }')"
    elif command -v shasum >/dev/null 2>&1; then
      ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ARCHIVE}" | awk '{ print $1 }')"
    else
      ACTUAL=""
    fi
    if [ -n "$ACTUAL" ] && [ "$ACTUAL" != "$EXPECTED" ]; then
      fail "checksum mismatch for ${ARCHIVE} (expected ${EXPECTED}, got ${ACTUAL})"
    fi
  fi
fi

mkdir -p "${TMP_DIR}/extract"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}/extract"

mkdir -p "${INSTALL_DIR}" "${BIN_DIR}"
rm -rf "${INSTALL_DIR}/bin"
mv "${TMP_DIR}/extract" "${INSTALL_DIR}/bin"
chmod +x "${INSTALL_DIR}/bin/tic80-tui" "${INSTALL_DIR}/bin/runner"
ln -sf "${INSTALL_DIR}/bin/tic80-tui" "${BIN_DIR}/tic80-tui"

printf 'Installed tic80-tui to %s/tic80-tui\n' "$BIN_DIR"

case ":${PATH}:" in
  *":${BIN_DIR}:"*)
    printf 'Run `tic80-tui` to start playing.\n'
    ;;
  *)
    printf '\nAdd %s to your PATH to run `tic80-tui` directly:\n' "$BIN_DIR"
    printf '  export PATH="%s:$PATH"\n' "$BIN_DIR"
    ;;
esac
