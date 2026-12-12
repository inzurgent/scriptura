#!/usr/bin/env bash
# Build aarch64 debug APK with MuPDF (pdf-engine).
# Prerequisites: rustup Android targets, JDK 17+, Android SDK/NDK (see README.md).
#
# Usage (from repo root):
#   source packaging/android/env.sh
#   ./packaging/android/build-debug-apk.sh
#
# Shell-only (no MuPDF) smoke:
#   ./packaging/android/build-debug-apk.sh --shell

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if [[ -z "${ANDROID_HOME:-}" || -z "${NDK_HOME:-}" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT/packaging/android/env.sh"
fi

MODE="${1:-mupdf}"

if [[ ! -d src-tauri/gen/android ]]; then
  echo "No gen/android — running: npx tauri android init --ci"
  npx tauri android init --ci
fi

export CI=true

case "$MODE" in
  --shell|shell)
    echo "Building shell APK (custom-protocol only, no MuPDF)…"
    npx tauri android build --debug --apk --target aarch64 --ci \
      -- --no-default-features --features custom-protocol
    ;;
  --mupdf|mupdf|*)
    echo "Building MuPDF APK (pdf-engine + custom-protocol)…"
    npx tauri android build --debug --apk --target aarch64 --ci \
      --features pdf-engine,custom-protocol -- --no-default-features
    ;;
esac

APK="src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk"
echo "APK: $ROOT/$APK"
ls -lh "$APK"
