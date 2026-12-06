# Scriptura Flatpak

App ID: **`org.scriptura.Scriptura`**  
Runtime: **GNOME 49** (Freedesktop 25.08)

## What is inside

- Scriptura (Tauri 2 + MuPDF) via wrapper → `scriptura-bin` (production `asset://` / `tauri://` embed; `custom-protocol`)
- Tesseract 5.5 + **eng** / **deu** tessdata_fast (+ PDF config)
- SANE backends + **scanimage** (USB scanners via `--device=all`)
- Display: Wayland + X11 + session-bus; WebKit DMABUF/NVIDIA quirks for Bazzite

## Download (Bazzite)

**Current:** [`flatpak-bazzite-10`](https://github.com/inzurgent/scriptura/releases/tag/flatpak-bazzite-10)

```bash
curl -L -o org.scriptura.Scriptura.flatpak \
  https://github.com/inzurgent/scriptura/releases/download/flatpak-bazzite-10/org.scriptura.Scriptura.flatpak

# Important: clear overrides left by older test builds
flatpak override --user --reset org.scriptura.Scriptura 2>/dev/null || true
flatpak uninstall --user -y org.scriptura.Scriptura || true
flatpak install --user --bundle ./org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

On launch, stderr should show a line like:
`scriptura-wrapper: DISPLAY=… WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland`

## Display / crash history

| Symptom | Cause | Fix |
|---------|-------|-----|
| Gdk Error 71 | WebKitGTK dmabuf on NVIDIA Wayland | `WEBKIT_DISABLE_DMABUF_RENDERER=1` (+ related) |
| Blank UI / localhost refused | Missing `custom-protocol` | Embed `frontendDist` via `tauri://` |
| `Failed to initialize GTK` (bazzite-1) | X11-only sockets | Grant Wayland + X11 |
| `Failed to initialize GTK` (bazzite-2) | Unset `WAYLAND_DISPLAY` + forced `GDK_BACKEND=x11` | **bazzite-3**: keep Wayland; choose backend from env |

## Build the `.flatpak`

```bash
chmod +x packaging/flatpak/build.sh
./packaging/flatpak/build.sh
# faster rebuild: FLATPAK_FORCE_CLEAN=0 ./packaging/flatpak/build.sh
```

Commit first — git source packages committed files only.

## Permissions (finish-args)

| Permission / env | Why |
|------------------|-----|
| Wayland + X11 + session-bus | GTK on Plasma Wayland; X11 fallback; D-Bus |
| dri | GPU |
| cups / network | Print / OCR packs |
| xdg-documents/download/pictures/desktop | Common PDF locations (no broad `home`) |
| `nofilesystem=/run/media` | Stop Gtk probing removable volumes |
| `xdg-run/gvfsd` + `org.gtk.vfs.*` | GVFS peer-to-peer |
| `GTK_USE_PORTAL=1` + FileChooser/Documents/OpenURI | Portal dialogs; quieter free-space warnings |
| **device=all** | SANE USB / local scanners |
| WebKit / NVIDIA env vars | Avoid Error 71 (wrapper sets `GDK_BACKEND` from display) |

## Windows note

WIA remains a stub in-app. Flatpak is Linux-only.
