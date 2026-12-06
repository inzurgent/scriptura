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

**Fixed in current builds** by defaulting to:

| Env | Value |
|-----|--------|
| `GDK_BACKEND` | `x11` (XWayland) |
| `WEBKIT_DISABLE_DMABUF_RENDERER` | `1` |
| `WEBKIT_DISABLE_COMPOSITING_MODE` | `1` |
| `__NV_DISABLE_EXPLICIT_SYNC` | `1` |

### Interim workaround (old bundle — GDK_BACKEND alone is not enough)

Flatpak still grants Wayland unless the socket is revoked. Use:

```bash
flatpak run --nosocket=wayland --socket=x11 \
  --env=GDK_BACKEND=x11 \
  --env=WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  --env=WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  org.scriptura.Scriptura
```

One-liner env-only (if you already overrode sockets):

```bash
env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET GDK_BACKEND=x11 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  flatpak run --nosocket=wayland --socket=x11 org.scriptura.Scriptura
```

Persistent fix without waiting for a new bundle:

```bash
flatpak override --user --nosocket=wayland --socket=x11 \
  --env=GDK_BACKEND=x11 \
  --env=WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  --env=WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  org.scriptura.Scriptura
flatpak run org.scriptura.Scriptura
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

1. Get the new bundle (~50 MB) from Project `artifacts/org.scriptura.Scriptura.flatpak` or rebuild.
2. Replace the installed app:

```bash
flatpak uninstall --user -y org.scriptura.Scriptura || true
flatpak install --user --bundle org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

3. Confirm crash workarounds are present:

```bash
flatpak info --show-permissions org.scriptura.Scriptura
# Expect env: GDK_BACKEND=x11, WEBKIT_DISABLE_DMABUF_RENDERER=1, …
```

4. Scanner check (optional):

```bash
flatpak run --command=scanimage org.scriptura.Scriptura -L
```

If a USB scanner is missing: `flatpak override --user --device=all org.scriptura.Scriptura`

## Permissions (finish-args)

| Permission / env | Why |
|------------------|-----|
| **X11 only** (no Wayland socket) | Avoid WebKitGTK Error 71 on Bazzite/NVIDIA |
| dri | GPU |
| cups | Print |
| network | Extra OCR packs |
| xdg-documents, download, pictures | Common PDF locations |
| FileChooser / Documents portals | Open/Save dialogs |
| **device=all** | SANE USB / local scanners |
| `TESSDATA_PREFIX` / `SANE_CONFIG_DIR` | Bundled OCR + SANE config |
| WebKit / GDK / NVIDIA env vars | Avoid Error 71 crash |

## Windows note

WIA remains a stub in-app. Flatpak is Linux-only.
