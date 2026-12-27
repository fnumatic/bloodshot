#!/usr/bin/env bash
# Check, test and rebuild site/game.wasm for the Schiffe versenken WebAssembly build.
set -euo pipefail

cd "$(dirname "$0")/.."

BLOOD_VERSION="${BLOOD_VERSION:-0.0.23}"

run_blood() {
  if [ -n "${BLOOD:-}" ]; then
    "$BLOOD" "$@"
  elif blood --version >/dev/null 2>&1; then
    blood "$@"
  elif command -v mise >/dev/null 2>&1; then
    mise x "http:blood@${BLOOD_VERSION}" -- blood "$@"
  else
    echo "error: no working blood compiler found (set BLOOD=/path/to/blood)" >&2
    exit 1
  fi
}

# Pick a Clang with the wasm32 target when BLOOD_CC is not set.
if [ -z "${BLOOD_CC:-}" ]; then
  for cc in clang-23 clang-22 clang-21 clang-20 clang; do
    if command -v "$cc" >/dev/null 2>&1 && "$cc" --print-targets 2>/dev/null | grep -q 'wasm32'; then
      export BLOOD_CC="$cc"
      break
    fi
  done
fi
if [ -z "${BLOOD_CC:-}" ]; then
  echo "error: need Clang with the wasm32 target (set BLOOD_CC=/path/to/clang)" >&2
  exit 1
fi

# wasm-ld is required for the wasm32-unknown-unknown link step.
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null 2>&1; then
  for candidate in /usr/lib/llvm-*/bin/wasm-ld; do
    if [ -x "$candidate" ]; then
      export BLOOD_WASM_LD="$candidate"
      break
    fi
  done
fi
if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null 2>&1; then
  echo "error: wasm-ld not found (install lld or set BLOOD_WASM_LD=/path/to/wasm-ld)" >&2
  exit 1
fi

echo "==> blood check"
run_blood check
echo "==> blood test"
run_blood test
echo "==> blood build (wasm32-unknown-unknown)"
run_blood build schiffe.root --target wasm32-unknown-unknown --emit cdylib --release -o site/game.wasm
echo "==> ok: site/game.wasm ($(wc -c < site/game.wasm) bytes)"
