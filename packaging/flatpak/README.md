# Scriptura Flatpak

App ID: **`org.scriptura.Scriptura`**  
Runtime: **GNOME 49** (Freedesktop 25.08)

## What is inside

- Scriptura (Tauri 2 + MuPDF) via wrapper → `scriptura-bin` (production `asset://` / `tauri://` embed; `custom-protocol`)
- Tesseract 5.5 + **eng** / **deu** tessdata_fast (+ PDF config)
- SANE backends + **scanimage** (fallback); **prefer host SANE** via `flatpak-spawn --host scanimage`
- Display: Wayland + X11 + session-bus; WebKit DMABUF/NVIDIA quirks for Bazzite

## Download (Bazzite)

**Current:** [`flatpak-bazzite-24`](https://github.com/inzurgent/scriptura/releases/tag/flatpak-bazzite-24)

Also: Linux [AppImage `appimage-1`](https://github.com/inzurgent/scriptura/releases/tag/appimage-1) · Windows [`windows-4`](https://github.com/inzurgent/scriptura/releases/tag/windows-4)

### Required reinstall (finish-args do not update in place)

`flatpak update` / reinstalling over an old user install can leave **old permissions and env**. For every new Scriptura bundle, run this full cycle:

```bash
curl -L -o org.scriptura.Scriptura.flatpak \
  https://github.com/inzurgent/scriptura/releases/download/flatpak-bazzite-24/org.scriptura.Scriptura.flatpak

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

bazzite-19+ lists/scans with **host** `scanimage` so Bazzite vendor backends appear (bundled Flatpak SANE often only has `test:0` / `test:1`).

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

On launch, stderr should show:
`scriptura-wrapper: … GDK_BACKEND=wayland GIO_USE_VFS=local GIO_USE_VOLUME_MONITOR=unix`

**Should not** show `stdbuf: failed to run command 'filter_stderr'` (fixed in bazzite-12).  
**Should not** spam `Gtk-WARNING **: Failed to measure available space` for `/run/media/...`.  
**bazzite-13:** drag-and-drop opens PDFs (needs `--filesystem=host` — WebKit DnD gives host `file://` paths, not portal FileTransfer).  
**bazzite-14:** text boxes are one FreeText object (border+text); double-click edits only the hit run/box; multi-select opens one edit field for the whole selection.  
**bazzite-15:** FreeText fill is white (not solid black); black border + black text via DA; PDF page centered in the viewport on resize/fullscreen.  
**bazzite-16:** committed FreeText is plain text only (border width 0, no `/C` fill); UI guide box only while drawing/editing.  
**bazzite-17:** document zoom — Ctrl+wheel, toolbar +/− / Fit width / Fit page / 100%, Ctrl+=/−/0.  
**bazzite-18:** Scan to PDF opens a scanner picker dialog (SANE list, last device, color/DPI/page size); empty list + Refresh; Flatpak `--device=all` for scanners.  
**bazzite-19:** Prefer host `scanimage` via `flatpak-spawn` (`--talk-name=org.freedesktop.Flatpak`); hide `test:` when real devices exist; label test-only clearly.  
**bazzite-20:** After each scan, Continue/Done dialog appends more pages into the same PDF; OCR-after-scan runs once on Done.  
**bazzite-21:** Host scanimage kill/timeout/cancel; all scan/MuPDF/work temps under `~/.cache/scriptura` on `/var/home` (never sandbox `/tmp` or composefs `/`); JPEG pages; ENOSPC names the path; Cancel during scan.  
**bazzite-22:** Settings — default zoom on open, accent button color, Continue scan mode (one PDF vs separate), Autosave, scan save folder default `Documents/scan`; one-PDF Continue appends in place (no cumulative work/ trail).  
**bazzite-23:** Settings language (EN/DE, persisted); denser PDF-editor chrome — regrouped toolbar (Find / Annotate / Text / Pages / Capture), tighter topbar, path in status bar; theme + accent unchanged.  
**bazzite-24:** Auto-clean leftover `work/scan-*.pdf` and scan job dirs on startup, scan Done, and quit (keeps open Autosave-off PDF); no manual cleanup button.

## Display / crash / warning history

| Symptom | Cause | Fix |
|---------|-------|-----|
| Gdk Error 71 | WebKitGTK dmabuf on NVIDIA Wayland | `WEBKIT_DISABLE_DMABUF_RENDERER=1` (+ related) |
| Blank UI / localhost refused | Missing `custom-protocol` | Embed `frontendDist` via `tauri://` |
| `Failed to initialize GTK` (bazzite-1) | X11-only sockets | Grant Wayland + X11 |
| `Failed to initialize GTK` (bazzite-2) | Unset `WAYLAND_DISPLAY` + forced `GDK_BACKEND=x11` | **bazzite-3**: keep Wayland; choose backend from env |
| GVFS peer / Gtk free-space (bazzite-8–10) | `home` / GVFS volume monitors list `/run/media` | **bazzite-11**: `GIO_USE_VFS=local`, `GIO_USE_VOLUME_MONITOR=unix`, drop `org.gtk.vfs.*` |
| `stdbuf: … filter_stderr` (bazzite-11) | `stdbuf` cannot exec a shell function | **bazzite-12**: `stdbuf … grep -v -E …` directly |
| DnD PDF does not open (bazzite-12) | WebKit/Tauri drops host `file://` paths; sandbox only had xdg-* | **bazzite-13**: `--filesystem=host` + `resolve_dropped_path` |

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
| **`filesystem=host`** | Drag-and-drop host paths / `file://` (WebKit does not use FileTransfer portal) |
| xdg-documents/download/pictures/desktop | Common PDF locations (redundant with host; kept for clarity) |
| `nofilesystem=/run/media,/media,/mnt` | Deny host removable mount paths (avoid Gtk free-space probes) |
| `GTK_USE_PORTAL=1` | Portal Open/Save dialogs |
| `GIO_USE_VFS=local` | No GVFS client |
| `GIO_USE_VOLUME_MONITOR=unix` | Ignore udisks2/GVFS remote volumes (silences `/run/media` probes) |
| FileChooser / Documents / OpenURI portals | Open/Save (no `org.gtk.vfs.*`) |
| **`talk-name=org.freedesktop.Flatpak`** | `flatpak-spawn --host scanimage` (host SANE / vendor backends) |
| **device=all** | Fallback in-sandbox SANE USB / local scanners |
| network | LAN multifunction scanners |
| WebKit / NVIDIA env vars | Avoid Error 71 (wrapper sets `GDK_BACKEND` from display) |

## Windows note

WIA remains a stub in-app. Flatpak is Linux-only.
