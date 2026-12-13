# Scriptura Linux AppImage

Tauri **AppImage** bundle for x86_64 Linux (portable alternative to Flatpak).

Feature parity: shared UI with Flatpak / Windows on **[`v0.1.11`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.11)**.

## Download

**Current release:** [`v0.1.11`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.11)

Artifact: [`Scriptura_0.1.11_amd64.AppImage`](https://github.com/inzurgent/scriptura/releases/download/v0.1.11/Scriptura_0.1.11_amd64.AppImage)

### Run

```bash
curl -L -o Scriptura.AppImage \
  https://github.com/inzurgent/scriptura/releases/download/v0.1.11/Scriptura_0.1.11_amd64.AppImage
chmod +x Scriptura.AppImage
./Scriptura.AppImage
```

Optional: install to `~/Applications/` or `/usr/local/bin/`.

**Requirements**

- x86_64 Linux with a working display (Wayland or X11)
- FUSE / `libfuse2` for typical AppImage mounting (or run with `--appimage-extract-and-run`)
- Optional OCR: host `tesseract` on `PATH` (+ eng/deu data)
- Optional scan: host `scanimage` (SANE)

On **Bazzite**, Flatpak remains the primary install; AppImage is for other distros or a single-file binary.

**Flatpak alternative:**

```bash
flatpak install --user --bundle Scriptura_0.1.11_amd64.flatpak
flatpak run org.scriptura.Scriptura
```

## Build (CI)

GitHub Actions: [`.github/workflows/linux-appimage.yml`](../../.github/workflows/linux-appimage.yml)

```bash
git tag v0.1.11
git push origin v0.1.11
```

Local (Debian/Ubuntu-like):

```bash
sudo apt-get install -y build-essential libwebkit2gtk-4.1-dev \
  librsvg2-dev patchelf libssl-dev libgtk-3-dev libfuse2 clang cmake pkg-config
npm ci --legacy-peer-deps
npm run tauri build -- --bundles appimage
# → src-tauri/target/release/bundle/appimage/*.AppImage
```
