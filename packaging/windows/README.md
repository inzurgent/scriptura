# Scriptura for Windows

App ID / product: **Scriptura** (`org.scriptura.app`)  
Feature parity target: Linux Flatpak **bazzite-24** (main shared UI).

## Download

GitHub Releases tagged `windows-*`. Prefer [`windows-4`](https://github.com/inzurgent/scriptura/releases/tag/windows-4) (Settings, language, chrome polish, autosave / Documents/scan prefs; matches Flatpak bazzite-24).

Artifact: **NSIS installer** `Scriptura_<version>_x64-setup.exe`

### Install

1. Download the `-setup.exe` from the release Assets.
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
- Linux Flatpak continues to use SANE/`scanimage` with a real device picker.

## Build (CI)

GitHub Actions: [`.github/workflows/windows.yml`](../../.github/workflows/windows.yml)

```bash
# Tag + push (preferred)
git tag windows-1
git push origin windows-1

# Or Actions → Windows → Run workflow → tag windows-1
```

Local (on a Windows machine with VS Build Tools, LLVM, Node, Rust):

```powershell
npm ci --legacy-peer-deps
npm run tauri build -- --bundles nsis
# → src-tauri\target\release\bundle\nsis\*.exe
```

## Signing

Installers are **unsigned** unless `TAURI_*` signing secrets are configured. SmartScreen may show a warning until a code-signing certificate is added.
