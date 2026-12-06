# Scriptura

**AGPL-3.0** open-source PDF editor for **Linux (Flatpak / Bazzite)** and **Windows**.

Fast viewing, **real base-content text editing**, page organize, **images→PDF / scan-to-PDF**, **searchable OCR** (Tesseract), and core annotations — aiming at PDF-XChange usefulness without Wine or commercial SDKs.

**Stack:** Tauri 2 + Rust core + **MuPDF** (AGPL) + **Tesseract** (external process) + **SANE** (`scanimage`) / WIA stub.

**Repository:** https://github.com/inzurgent/scriptura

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
- [x] Flatpak draft manifest (`packaging/flatpak/`) — not CI-built yet
- [ ] Flatpak production build + Windows packaging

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

## License

GNU Affero General Public License v3.0 — see [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE).

Corresponding source must be offered with every binary distribution (Flatpak, Windows installer).
