#!/usr/bin/env bash
# Source before any Scriptura Android build on Bazzite / Linux.
# Usage: source packaging/android/env.sh

set -euo pipefail

# Rust
if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi

# Homebrew OpenJDK 17 (preferred). A system JDK 17+ also works.
if [[ -x /home/linuxbrew/.linuxbrew/opt/openjdk@17/bin/java ]]; then
  export JAVA_HOME=/home/linuxbrew/.linuxbrew/opt/openjdk@17
elif [[ -n "${JAVA_HOME:-}" && -x "${JAVA_HOME}/bin/java" ]]; then
  :
elif [[ -x /usr/lib/jvm/java-21-openjdk-amd64/bin/java ]]; then
  export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
elif command -v java >/dev/null 2>&1; then
  _java_bin="$(readlink -f "$(command -v java)")"
  export JAVA_HOME="$(dirname "$(dirname "$_java_bin")")"
else
  echo "env.sh: set JAVA_HOME to a JDK 17+ install" >&2
  return 1 2>/dev/null || exit 1
fi
export PATH="$JAVA_HOME/bin:${PATH:-}"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
# Pin NDK. Spike validated on 28.2.13676358 (Qyra docs used 27.x; 28 works with same flags).
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/28.2.13676358}"
export ANDROID_NDK_ROOT="$NDK_HOME"
export ANDROID_NDK_HOME="$NDK_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

if [[ ! -d "$ANDROID_HOME" ]]; then
  echo "env.sh: ANDROID_HOME missing: $ANDROID_HOME" >&2
  return 1 2>/dev/null || exit 1
fi
if [[ ! -d "$NDK_HOME" ]]; then
  echo "env.sh: NDK_HOME missing: $NDK_HOME (install via sdkmanager \"ndk;28.2.13676358\")" >&2
  return 1 2>/dev/null || exit 1
fi

# --- MuPDF / mupdf-sys Android cross-compile (Qyra-style) ---
# 1) Undef HAVE_ANDROID so missing androidfonts.c is skipped (bundled TOFU fonts remain).
# 2) Point bindgen at the NDK sysroot (not host glibc headers).
# 3) Force NDK ld.lld + aarch64 ELF emulation for `ld -r -b binary` font/zip embeds.
_SYSROOT="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/sysroot"
_LLD="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld"

export CFLAGS_aarch64_linux_android="${CFLAGS_aarch64_linux_android:--UHAVE_ANDROID}"
export BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android="${BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android:---sysroot=${_SYSROOT} --target=aarch64-linux-android24}"
export LD="${LD:-$_LLD}"
export LDFLAGS="${LDFLAGS:--m aarch64linux}"

# Avoid polluted PKG_CONFIG_PATH from Flutter/other toolchains breaking desktop checks later.
# (Do not export empty — just leave alone unless you need to clear it yourself.)

echo "ANDROID_HOME=$ANDROID_HOME"
echo "NDK_HOME=$NDK_HOME"
echo "JAVA_HOME=$JAVA_HOME"
java -version 2>&1 | head -1
