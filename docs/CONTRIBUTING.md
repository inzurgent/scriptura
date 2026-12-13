# Contributing to Scriptura

Thanks for your interest! Scriptura is **AGPL-3.0** open-source — anyone may fork, modify, and redistribute under the same terms. This guide covers local dev setup, project structure, and contribution workflow.

---

## Prerequisites

| Component | Minimum | Notes |
|---|---|---|
| Rust | 1.87+ | `rustup default stable` |
| Node.js | 20+ (CI uses 22) | via `nvm` or your distro's package manager |
| npm | latest from Node | used for frontend deps + Vite |
| Linux GTK/WK deps | — | see platform-specific notes below |

### Linux (Debian / Ubuntu / Fedora)

```bash
# Debian/Ubuntu-like
sudo apt install build-essential libwebkit2gtk-4.1-dev \
  librsvg2-dev patchelf libssl-dev libgtk-3-dev clang cmake pkg-config \
  tesseract-ocr libtesseract-dev scanimage libsane-dev

# Fedora / RHEL
sudo dnf install webkit2gtk4.1-devel librsvg2-devel patchelf gtk3-devel \
  clang cmake pkgconf-pkg-config tesseract tesseract-data-eng sane-backends-devel
```

### macOS (Apple Silicon)

Tauri 2 + WebKitGTK has limited macOS support. You'll need the WebKitGTK port:

```bash
brew install webkitgtk rust nodejs npm
# Note: some features may not work on macOS; Linux/Windows are primary targets.
```

### Windows

Install via [rustup](https://rustup.rs/) and [Node.js](https://nodejs.org/). You also need LLVM for `mupdf-sys` bindgen:

1. Install [LLVM](https://llvm.org/) (add to PATH) or use the MSVC toolchain with clang.
2. Visual Studio Build Tools (C++ workload).

---

## Known Issue: Spaces in Paths

**MuPDF's bundled Makefile does not handle spaces in file paths.** If your project lives under a directory containing spaces (e.g. `~/Documents/Unsloth Studio/Projects/scriptura`), the build **will fail**.

### Workarounds

1. **Clone to a space-free path:**
   ```bash
   mkdir -p ~/projects && cd ~/projects && git clone https://github.com/inzurgent/scriptura.git
   ```

2. **Redirect cargo's target directory** (if you must keep the project in a spaced path):
   ```bash
   export CARGO_TARGET_DIR="$HOME/.cache/scriptura/cargo-build"
   cd ~/Documents/Unsloth\ Studio/Projects/scriptura/src-tauri
   cargo build
   ```

3. **Use a symlink** (Linux/macOS only):
   ```bash
   ln -s ~/Documents/Unsloth\ Studio/Projects/scriptura /tmp/scriptura
   cd /tmp/scriptura && npm install && npm run tauri dev
   ```

---

## Development Workflow

```bash
# 1. Clone and enter the repo
git clone https://github.com/inzurgent/scriptura.git
cd scriptura

# 2. Install frontend deps
npm install

# 3. Launch Tauri dev server (hot-reload for React + Rust)
npm run tauri dev

# 4. Build release
npm run tauri build
```

### Offline engine smoke test

Run the PDF engine without GUI:

```bash
cd src-tauri
cargo run --features pdf-engine --bin scriptura-smoke
```

This exercises `PdfDocument::open`, page rendering, text extraction, and OCR — useful for CI or headless testing.

---

## Project Structure

```
scriptura/
├── src/                  # React frontend (TypeScript)
│   ├── App.tsx           # Main app shell, state machine, all Tauri commands
│   ├── SignaturesModal.tsx  # Signature draw/import UI
│   ├── i18n.ts           # Localization (en / de)
│   └── theme.ts          # CSS variable theming (dark/light)
├── src-tauri/            # Rust backend (Tauri 2)
│   ├── src/
│   │   ├── lib.rs        # Tauri command registry, module imports
│   │   ├── main.rs       # Entry point (windows_subsystem = "windows")
│   │   ├── pdf/mod.rs    # MuPDF engine: render, edit, search, merge, annotate
│   │   ├── ocr/mod.rs    # Tesseract OCR: rasterize → tessdata → merge
│   │   ├── scan/mod.rs   # SANE (Linux) / WIA stub (Windows) scanning
│   │   └── signatures.rs # Signature library: save, import, delete, read_data_url
│   ├── Cargo.toml        # Dependencies + features (pdf-engine, custom-protocol)
│   ├── tauri.conf.json   # App config, bundle targets (NSIS / MSI)
│   └── build.rs          # Tauri build script
├── .github/workflows/    # CI: Windows NSIS/MSI + Linux AppImage
├── packaging/            # Flatpak manifest, AppImage notes, Windows installer docs
└── docs/                 # This directory
```

### Architecture Overview

**Tauri 2** bridges a React frontend to a Rust backend via `invoke()` calls. The Rust crate (`scriptura_lib`) exposes ~40 commands through Tauri's command system:

- **`pdf_*`** — MuPDF-based PDF operations (render, edit text, search, merge, page ops)
- **`ocr_*`** — OCR pipeline: rasterize pages via MuPDF → run Tesseract → merge OCR layer back into PDF
- **`scan_*`** — Hardware scanning: SANE on Linux (`scanimage`), WIA stub on Windows
- **`app_*`** — App lifecycle, work directory management, cleanup

Each command is **stateless**: open the document, do work, save, drop. This means every operation re-parses the PDF from disk. For large documents (500+ pages) this can be memory-intensive; batch operations (`render_pages_batch`) were added to mitigate this for thumbnail generation and bulk page ops.

**Frontend state** lives in React hooks: `useEffect` gates startup logic, `useState` drives the UI, refs prevent stale closures during async callbacks. The app uses a mutation-based pattern (`applyMutation`) for undo/redo tracking.

---

## Adding Features

### New Tauri Command

1. Add your function to the appropriate module (`pdf/mod.rs`, `ocr/mod.rs`, etc.)
2. Register it in `src-tauri/src/lib.rs`:
   ```rust
   #[tauri::command]
   fn my_new_command(arg: String) -> Result<String, String> {
       // ...
   }

   // In setup() or command handler list:
   .invoke_handler(tauri::generate_handler![
       // ... existing commands ...
       my_new_command,
   ])
   ```
3. Call it from the frontend via `invoke("my_new_command", { arg: "value" })`

### New Frontend Component

1. Create a `.tsx` file in `src/`
2. Import and render it inside `App.tsx`
3. Use CSS variables from `theme.ts` for consistent styling

---

## Testing

There are no automated tests yet. Manual testing checklist:

- [ ] Open a multi-page scanned PDF → verify rendering at various zoom levels (50%, 100%, 200%, 400%)
- [ ] Run OCR on a scanned document → verify text layer is selectable/searchable
- [ ] Edit text content → verify changes persist after save/reopen
- [ ] Page operations (rotate, delete, reorder) → verify page count and order are correct
- [ ] Annotations (highlight, note, ink) → verify they appear in the saved PDF
- [ ] Signature placement → verify signatures render correctly on pages

### Smoke test (headless)

```bash
cd src-tauri && cargo run --features pdf-engine --bin scriptura-smoke
```

---

## Packaging

### Flatpak (Linux / Bazzite)

```bash
./packaging/flatpak/build.sh
# → packaging/flatpak/org.scriptura.Scriptura.flatpak
```

Requires `flatpak` and `flatpak-builder`. The build script installs the GNOME 49 SDK automatically.

### AppImage (Linux)

Trigger via CI by pushing a tag, or build locally:

```bash
npm run tauri build -- --bundles appimage
# → src-tauri/target/release/bundle/appimage/*.AppImage
```

Requires `libfuse2` on the host system.

### Windows

CI builds NSIS + MSI on push of a `v*` tag. Local build:

```powershell
npm run tauri build -- --bundles nsis
# → src-tauri\target\release\bundle\nsis\*.exe
```

Installers are unsigned by default — SmartScreen will show a warning until a code-signing certificate is configured via `TAURI_*` environment secrets.

---

## Submitting Changes

1. **Fork** the repository
2. **Create a feature branch**: `git checkout -b feat/my-feature`
3. **Make your changes** — keep commits focused and messages descriptive
4. **Test** manually on your platform (Linux preferred, Windows appreciated)
5. **Open a Pull Request** — include:
   - What changed and why
   - Screenshots for UI changes
   - Steps to test
   - Platform(s) tested

---

## Reporting Issues

Use GitHub Issues with these labels when possible:

- `bug` — unexpected behavior or crash
- `enhancement` — feature request
- `platform-linux` / `platform-windows` — platform-specific issues
- `performance` — slow rendering, high memory usage

Include:
- Scriptura version
- OS and distro (or Windows version)
- Steps to reproduce
- Screenshots or screen recordings if UI-related

---

## License

Scriptura is licensed under **GNU Affero General Public License v3.0** (`AGPL-3.0-only`). Any modifications you distribute must also be open-source under the same license. See [`LICENSE`](../LICENSE) for full text.

Corresponding source must accompany every binary distribution (Flatpak, Windows installer, AppImage).

---

## Credits

Built with:
- [Tauri 2](https://tauri.app/) — cross-platform desktop framework
- [MuPDF](https://mupdf.com/) — PDF engine (AGPL)
- [Tesseract OCR](https://github.com/tesseract-ocr/tesseract) — OCR engine
- [SANE](http://www.sane-project.org/) — scanner access (Linux)
- [React 19](https://react.dev/) — UI framework

Special thanks to all contributors who've reported bugs, tested builds, and submitted PRs.
