# Scriptura Flatpak

App ID: **`org.scriptura.Scriptura`**  
Runtime: **GNOME 49** (Freedesktop 25.08)

## What is inside

- Scriptura (Tauri 2 + MuPDF) via wrapper → `scriptura-bin` (production `asset://` / `tauri://` embed; `custom-protocol`)
- Tesseract 5.5 + **eng** / **deu** tessdata_fast (+ PDF config)
- SANE backends + **scanimage** (fallback); **prefer host SANE** via `flatpak-spawn --host scanimage`
- Display: Wayland + X11 + session-bus; WebKit DMABUF/NVIDIA quirks for Bazzite

## Download

**Current:** [`v0.1.9`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.9) (Flatpak + AppImage + Windows + Android), with 1% zoom steps and Undo / Redo.  
Previous Linux packages: [`v0.1.4`](https://github.com/inzurgent/scriptura/releases/tag/v0.1.4).

### Required reinstall (finish-args do not update in place)

`flatpak update` / reinstalling over an old user install can leave **old permissions and env**. For every new Scriptura bundle, run this full cycle:

```bash
curl -L -o org.scriptura.Scriptura.flatpak \
  https://github.com/inzurgent/scriptura/releases/download/v0.1.9/org.scriptura.Scriptura.flatpak

# REQUIRED — clear overrides + remove old build so new finish-args apply
flatpak override --user --reset org.scriptura.Scriptura 2>/dev/null || true
flatpak uninstall --user -y org.scriptura.Scriptura || true

flatpak install --user --bundle ./org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

Confirm the new build:

```bash
flatpak info --show-permissions org.scriptura.Scriptura
# expect: filesystems include host + !/run/media
# expect: talk names include org.freedesktop.Flatpak (host scanimage)
# expect: GIO_USE_VFS=local, GIO_USE_VOLUME_MONITOR=unix, GTK_USE_PORTAL=1
# expect: NO org.gtk.vfs.*
flatpak run --command=env org.scriptura.Scriptura | grep -E 'GIO_USE_|GTK_USE_PORTAL'
```

### Scanners (host SANE)

Lists/scans with **host** `scanimage` so Bazzite vendor backends appear (bundled Flatpak SANE often only has `test:0` / `test:1`).

Verify on the host (outside Flatpak):

```bash
scanimage -L
# then from inside the app sandbox:
flatpak run --command=flatpak-spawn org.scriptura.Scriptura --host scanimage -L
```

If the dialog still only shows fakes or is empty after reinstall, one-time override (normally already in the bundle):

```bash
flatpak override --user --talk-name=org.freedesktop.Flatpak org.scriptura.Scriptura
```

### Recovery if scan hangs

```bash
pkill -f scanimage
flatpak kill org.scriptura.Scriptura
```

## Build the `.flatpak`

```bash
chmod +x packaging/flatpak/build.sh
./packaging/flatpak/build.sh
# faster rebuild: FLATPAK_FORCE_CLEAN=0 ./packaging/flatpak/build.sh
```

Commit first — git source packages committed files only.

## Permissions (finish-args)

See `org.scriptura.Scriptura.yml` for the full finish-args list (host FS for DnD, Flatpak talk-name for host scanimage, device=all for scanners, Wayland+X11, portal file choosers).
