# Scriptura Flatpak

App ID: **`org.scriptura.Scriptura`**  
Runtime: **GNOME 49** (Freedesktop 25.08)

## What is inside

- Scriptura (Tauri 2 + MuPDF) via wrapper → `scriptura-bin` (production `asset://` embed; `custom-protocol`)
- Tesseract 5.5 + **eng** / **deu** tessdata_fast (+ PDF config)
- SANE backends + **scanimage** (USB scanners via `--device=all`)
- Bazzite/NVIDIA/Wayland crash workarounds baked into the wrapper + finish-args

## Wayland Error 71 (instant quit)

Tauri/WebKitGTK on Bazzite (especially NVIDIA + Wayland) often dies with:

```text
Gdk-Message: Error 71 (Protocol error) dispatching to Wayland display.
```

**Current builds (`flatpak-bazzite-2`+):** grant **both** Wayland and X11 sockets (needed for GTK/XWayland on Plasma). The wrapper prefers X11 when `DISPLAY` is set (unsets `WAYLAND_DISPLAY`) and keeps:

| Env | Value |
|-----|--------|
| `GDK_BACKEND` | `x11` when `DISPLAY` is set |
| `WEBKIT_DISABLE_DMABUF_RENDERER` | `1` |
| `WEBKIT_DISABLE_COMPOSITING_MODE` | `1` |
| `__NV_DISABLE_EXPLICIT_SYNC` | `1` |

Download: https://github.com/inzurgent/scriptura/releases/download/flatpak-bazzite-2/org.scriptura.Scriptura.flatpak

### Interim workaround (old `flatpak-bazzite-1` — GTK init fail / Error 71)

```bash
# Prefer new release. If stuck on bazzite-1:
flatpak override --user --reset org.scriptura.Scriptura 2>/dev/null || true
flatpak override --user --socket=wayland --socket=x11 \
  --env=GDK_BACKEND=x11 \
  --env=WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  --env=WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  org.scriptura.Scriptura
# And launch with DISPLAY preferred:
env -u WAYLAND_DISPLAY GDK_BACKEND=x11 flatpak run org.scriptura.Scriptura
```

## Build the `.flatpak`

```bash
chmod +x packaging/flatpak/build.sh
./packaging/flatpak/build.sh
# faster rebuild (reuse leptonica/tesseract/sane cache):
# FLATPAK_FORCE_CLEAN=0 ./packaging/flatpak/build.sh
```

Output: `packaging/flatpak/org.scriptura.Scriptura.flatpak`  
Commit first — git source packages committed files only.

## Reinstall on Bazzite

```bash
curl -L -o org.scriptura.Scriptura.flatpak \
  https://github.com/inzurgent/scriptura/releases/download/flatpak-bazzite-2/org.scriptura.Scriptura.flatpak
flatpak override --user --reset org.scriptura.Scriptura 2>/dev/null || true
flatpak uninstall --user -y org.scriptura.Scriptura || true
flatpak install --user --bundle ./org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

Confirm:

```bash
flatpak info --show-permissions org.scriptura.Scriptura
# sockets include wayland + x11; env has WEBKIT_DISABLE_DMABUF_RENDERER=1
```

4. Scanner check (optional):

```bash
flatpak run --command=scanimage org.scriptura.Scriptura -L
```

If a USB scanner is missing: `flatpak override --user --device=all org.scriptura.Scriptura`

## Permissions (finish-args)

| Permission / env | Why |
|------------------|-----|
| Wayland **and** X11 sockets | GTK init on Plasma Wayland + XWayland |
| dri | GPU |
| Wrapper prefers X11 when `DISPLAY` set | Avoid WebKit Error 71 |
| cups | Print |
| network | Extra OCR packs |
| xdg-documents, download, pictures | Common PDF locations |
| FileChooser / Documents portals | Open/Save dialogs |
| **device=all** | SANE USB / local scanners |
| `TESSDATA_PREFIX` / `SANE_CONFIG_DIR` | Bundled OCR + SANE config |
| WebKit / GDK / NVIDIA env vars | Avoid Error 71 crash |

## Windows note

WIA remains a stub in-app. Flatpak is Linux-only.
