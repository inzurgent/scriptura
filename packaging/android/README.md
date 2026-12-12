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

## v0.1.9

The debug APK includes the shared 1% zoom step and Undo / Redo toolbar buttons. Those controls stay visible on narrow layouts. Pinch zoom is optional; the toolbar `+` / `−` buttons step by 1%.

Sideload the release asset:

```bash
adb install -r Scriptura_0.1.9_android-debug.apk
adb shell am start -n org.scriptura.app/.MainActivity
```

## MVP status (2026-12-11) — ready for sideload smoke

| Check | Result |
|-------|--------|
| MuPDF aarch64 debug APK | OK |
| Open / render via SAF → cache | OK (`docIo.ts`) |
| Save / Save As via SAF write-back | OK |
| Reload rematerializes content:// | OK |
| Signatures library (app data) draw/import/place | OK |
| Annotate / text edit / page ops on work path | OK (same MuPDF commands) |
| Images → PDF (gallery) | OK; prompts Save As |
| SANE / OCR / desktop fixtures | Hidden / unavailable on Android |
| Camera capture | Deferred |
| Device / emulator smoke | **User** — no AVD on this host |

Debug APK is large (~280–290 MB unstripped).

## Sideload smoke checklist

```bash
# USB debugging on, authorize the machine
adb devices
adb install -r \
  src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb shell am start -n org.scriptura.app/.MainActivity
```

On device:

1. **Open** a PDF from Downloads/Files (SAF) — page should render.
2. Zoom / pan; try highlight or ink; **Save** / **Save As** back to Files.
3. **Signatures** — draw or import, Place, drag a box on the page, Save.
4. **Images → PDF** — pick gallery photos, then **Save As**.

Optional local APK copy (gitignored): `packaging/android/.local/app-universal-debug.apk`.

## Desktop

Do not source Android `LD`/`LDFLAGS` into desktop Tauri builds. Keep Linux/Windows packaging under `packaging/flatpak`, `packaging/appimage`, `packaging/windows`.

## Next (post-sideload)

1. Fix any device-only issues found in smoke.
2. Optional camera → PDF; touch UX polish.
3. Optional CI: `workflow_dispatch` debug APK artifact.
