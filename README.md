# Scriptura

**AGPL-3.0** open-source PDF editor for **Linux (Flatpak / AppImage)** and **Windows**.

Fast viewing, **real base-content text editing**, page organize, **images→PDF / scan-to-PDF**, **searchable OCR** (Tesseract), and core annotations — aiming at PDF-XChange usefulness without Wine or commercial SDKs.

**Stack:** Tauri 2 + Rust core + **MuPDF** (AGPL) + **Tesseract** (external process) + **SANE** (`scanimage`) / WIA stub.

**Repository:** https://github.com/inzurgent/scriptura

## Download

**Current Windows release:** [**v0.1.10**](https://github.com/inzurgent/scriptura/releases/tag/v0.1.10) — Windows NSIS. Freehand keeps multiple strokes, find and replace work across the document, signatures land in the drag box, and highlight stays visible after Save.

Previous Windows and multi-platform release: [v0.1.9](https://github.com/inzurgent/scriptura/releases/tag/v0.1.9) — Linux Flatpak and AppImage, Windows NSIS, and an Android debug APK.

### Flatpak (Bazzite / Linux)

```bash
curl -L -o org.scriptura.Scriptura.flatpak \
  https://github.com/inzurgent/scriptura/releases/download/v0.1.9/org.scriptura.Scriptura.flatpak
flatpak override --user --reset org.scriptura.Scriptura 2>/dev/null || true
flatpak uninstall --user -y org.scriptura.Scriptura || true
flatpak install --user --bundle ./org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

Details / scanner permissions: [`packaging/flatpak/README.md`](./packaging/flatpak/README.md).

### Windows

Download [`Scriptura_0.1.10_x64-setup.exe`](https://github.com/inzurgent/scriptura/releases/download/v0.1.10/Scriptura_0.1.10_x64-setup.exe) from the release, run the installer, launch **Scriptura**.

OCR needs Tesseract on `PATH` (optional). Hardware scanning is Linux-only for now — use Images→PDF. Details: [`packaging/windows/README.md`](./packaging/windows/README.md).

### Linux AppImage

```bash
curl -L -o Scriptura.AppImage \
  https://github.com/inzurgent/scriptura/releases/download/v0.1.9/Scriptura_0.1.9_amd64.AppImage
chmod +x Scriptura.AppImage
./Scriptura.AppImage
```

Details: [`packaging/appimage/README.md`](./packaging/appimage/README.md).

### Android

```bash
curl -L -o Scriptura_0.1.9_android-debug.apk \
  https://github.com/inzurgent/scriptura/releases/download/v0.1.9/Scriptura_0.1.9_android-debug.apk
adb install -r Scriptura_0.1.9_android-debug.apk
adb shell am start -n org.scriptura.app/.MainActivity
```

Details: [`packaging/android/README.md`](./packaging/android/README.md).

## Status

MVP core in progress:

- [x] MuPDF render canvas (PNG page view)
- [x] Content text edit (redact + insert)
- [x] Searchable OCR + eng/deu tessdata pack install to app data
- [x] Page ops (rotate / delete / reorder / merge) + images→PDF
- [x] Annotations: highlight, sticky note, freehand ink
- [x] UI i18n **en** / **de**
- [x] File open/save dialogs, find-on-page highlights, OCR lang picker, canvas freehand
- [x] SANE scan via `scanimage` (Linux; WIA still stub on Windows)
- [x] Flatpak (GNOME 49) — installable `.flatpak` with Tesseract + SANE
- [x] Windows packaging (NSIS via GitHub Actions; WIA still stub)
- [x] Linux AppImage (Tauri via GitHub Actions)
- [x] Default zoom on open (Fit width / Fit page / 100% / Custom %)
- [x] Zoom range 1%–400% (toolbar, wheel, Custom default)
- [x] Live zoom steps by 1% (toolbar, Ctrl+/-, Ctrl+wheel)
- [x] PDF signatures (draw/import, place, reuse library)

## Develop

Prerequisites: Rust **≥ 1.87**, Node 20+, Linux Tauri deps (webkit2gtk 4.1), `tesseract` with eng/deu.

```bash
cd scriptura
npm install
npm run tauri dev
```

Offline engine smoke (no GUI):

```bash
cd src-tauri
cargo run --features pdf-engine --bin scriptura-smoke
```

Enable/disable MuPDF via Cargo feature `pdf-engine` (on by default).

Build Flatpak locally:

```bash
./packaging/flatpak/build.sh
# → packaging/flatpak/org.scriptura.Scriptura.flatpak
```

## License

GNU Affero General Public License v3.0 — see [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE).

Corresponding source must be offered with every binary distribution (Flatpak, Windows installer, AppImage).
