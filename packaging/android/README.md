# Scriptura Android (spike)

Build a **debug APK** on Linux (validated on Bazzite) with Tauri 2 + React + MuPDF (`mupdf` 0.8). Desktop Flatpak / AppImage / Windows pipelines are unchanged.

`src-tauri/gen/` is gitignored — run `tauri android init` once per clone.

## Prerequisites

| Tool | Notes |
|------|--------|
| JDK 17+ | Homebrew `openjdk@17` recommended |
| Android SDK | `$HOME/Android/Sdk` (platforms, build-tools, cmdline-tools, platform-tools) |
| NDK | Spike pinned to **28.2.13676358** (already on this machine). 27.x also fine with the same flags |
| Rust | `rustup` + targets: `aarch64-linux-android` (and others if needed) |
| Node 20+ | `npm ci` at repo root |

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

## One-time init

```bash
cd ~/src/scriptura
source packaging/android/env.sh
npm ci
npx tauri android init --ci
```

Plugins stay on `tauri::Builder` (not inside `setup()` — [tauri#13990](https://github.com/tauri-apps/tauri/issues/13990)). `lib.rs` already has `#[cfg_attr(mobile, tauri::mobile_entry_point)]`.

## Build debug APK (aarch64)

```bash
source packaging/android/env.sh
./packaging/android/build-debug-apk.sh          # with MuPDF
# or
./packaging/android/build-debug-apk.sh --shell  # React shell only
```

Output:

```text
src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

Equivalent manual command (MuPDF):

```bash
npx tauri android build --debug --apk --target aarch64 --ci \
  --features pdf-engine,custom-protocol -- --no-default-features
```

## MuPDF NDK env (required)

`env.sh` exports Qyra-style fixes for `mupdf-sys` on Android:

1. `CFLAGS_aarch64_linux_android=-UHAVE_ANDROID` — skip missing `androidfonts.c`; use bundled TOFU fonts.
2. `BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android` — NDK sysroot + `aarch64-linux-android24`.
3. `LD=$NDK/.../ld.lld` and `LDFLAGS=-m aarch64linux` — font/zip `ld -r -b binary` embeds must be aarch64, not host x86_64.

Without these, `mupdf-sys` typically fails compile or link.

## Spike status (2026-12-11)

| Check | Result |
|-------|--------|
| Shell APK (no MuPDF) | OK |
| MuPDF / `mupdf` 0.8 aarch64 APK | OK (symbols + “Written by MuPDF 1.27.2” in `.so`) |
| Device / emulator `pdf_render_page` smoke | **Not run** — no AVD/device attached on the spike host |
| SAF content-URI I/O | Not implemented (next phase) |
| OCR / SANE | Out of scope |

Debug APK size is large (~280 MB unstripped). Sideload with `adb install -r …/app-universal-debug.apk` when a device is available.

## Desktop

Do not source Android `LD`/`LDFLAGS` into desktop Tauri builds. Keep Linux/Windows packaging under `packaging/flatpak`, `packaging/appimage`, `packaging/windows`.

## Next

1. Install/run emulator or USB device; smoke `pdf_render_page` on a fixture PDF.
2. SAF session adapter (content URI → app cache → MuPDF paths).
3. `cfg(target_os = "android")` gates for scan/OCR UI.
4. Optional CI: `workflow_dispatch` debug APK artifact (not on every desktop release).
