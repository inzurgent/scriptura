# Scriptura for Windows

App ID / product: **Scriptura** (`org.scriptura.app`)  
Feature parity: shared UI with Linux builds on **[`v0.1.4`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.4)**; Windows **v0.1.7** adds Undo and Redo, and rotates the current page left or right while keeping that orientation after Save.

## Download

**Current release:** [`v0.1.7`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.7)

Artifact: **NSIS installer** [`Scriptura_0.1.7_x64-setup.exe`](https://github.com/inzurgent/scriptura/releases/download/v0.1.7/Scriptura_0.1.7_x64-setup.exe)

### Install

1. Download the `-setup.exe` from the [v0.1.7](https://github.com/inzurgent/scriptura/releases/tag/v0.1.7) Assets.
2. Run the installer (per-user or machine — NSIS offers both).
3. Start **Scriptura** from the Start menu.

**Requirements**

- Windows 10/11 x64
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (usually already installed)
- Optional OCR: [Tesseract for Windows (UB Mannheim)](https://github.com/UB-Mannheim/tesseract/wiki) on `PATH`

### OCR notes

- First OCR use downloads **eng** / **deu** tessdata into `%LOCALAPPDATA%\scriptura\tessdata`.
- Without `tesseract.exe` on `PATH`, OCR actions fail with a clear error; PDF editing still works.

### Scanner notes

- **Scan to PDF** opens the shared scanner dialog; on Windows it explains that hardware scanning is not available yet.
- **WIA remains a stub** — use **Images → PDF** (or scan externally, then open).
- Linux Flatpak / AppImage use SANE/`scanimage`.

## Build (CI)

GitHub Actions: [`.github/workflows/windows.yml`](../../.github/workflows/windows.yml)

```bash
# Preferred: cut a version release tag (uploads NSIS onto that GitHub Release)
git tag v0.1.7
git push origin v0.1.7

# Or Actions → Windows → Run workflow → tag v0.1.7
```

Local (on a Windows machine with VS Build Tools, LLVM, Node, Rust):

```powershell
npm ci --legacy-peer-deps
npm run tauri build -- --bundles nsis
# → src-tauri\target\release\bundle\nsis\*.exe
```

## Signing

Installers are **unsigned** unless `TAURI_*` signing secrets are configured. SmartScreen may show a warning until a code-signing certificate is added.
