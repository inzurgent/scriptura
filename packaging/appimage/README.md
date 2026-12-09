# Scriptura Linux AppImage

Tauri **AppImage** bundle for x86_64 Linux (portable alternative to Flatpak).

Feature parity target: Flatpak **bazzite-24** / Windows **windows-4** (shared UI on main).

## Download

GitHub Releases tagged `appimage-*`. Prefer [`appimage-1`](https://github.com/inzurgent/scriptura/releases/tag/appimage-1).

Artifact: **`Scriptura_<version>_amd64.AppImage`** (exact name may vary slightly by Tauri version).

### Run

```bash
curl -L -o Scriptura.AppImage \
  https://github.com/inzurgent/scriptura/releases/download/appimage-1/Scriptura_0.1.0_amd64.AppImage
# If the asset name differs, download from the release page Assets list.
chmod +x Scriptura.AppImage
./Scriptura.AppImage
```

Optional: install to `~/Applications/` or `/usr/local/bin/`.

**Requirements**

- x86_64 Linux with a working display (Wayland or X11)
- FUSE / `libfuse2` for typical AppImage mounting (or run with `--appimage-extract-and-run`)
- Optional OCR: host `tesseract` on `PATH` (+ eng/deu data)
- Optional scan: host `scanimage` (SANE)

On **Bazzite**, Flatpak (`flatpak-bazzite-*`) remains the primary install; AppImage is for other distros or users who prefer a single-file binary.

## Build (CI)

GitHub Actions: [`.github/workflows/linux-appimage.yml`](../../.github/workflows/linux-appimage.yml)

```bash
git tag appimage-1
git push origin appimage-1
```

Local (Debian/Ubuntu-like):

```bash
sudo apt-get install -y build-essential libwebkit2gtk-4.1-dev \
  librsvg2-dev patchelf libssl-dev libgtk-3-dev libfuse2 clang cmake pkg-config
npm ci --legacy-peer-deps
npm run tauri build -- --bundles appimage
# → src-tauri/target/release/bundle/appimage/*.AppImage
```
