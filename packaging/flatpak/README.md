# Scriptura Flatpak

App ID: **`org.scriptura.Scriptura`**  
Runtime: **GNOME 49** (Freedesktop 25.08)

## What is inside

- Scriptura (Tauri 2 + MuPDF)
- Tesseract 5.5 + **eng** / **deu** tessdata_fast (+ PDF config)
- SANE backends + **scanimage** (USB scanners via `--device=all`)

## Build the `.flatpak`

From the repo root (needs `flatpak` + `flatpak-builder`, network for first SDK download and Cargo/npm):

```bash
chmod +x packaging/flatpak/build.sh
./packaging/flatpak/build.sh
```

Output: `packaging/flatpak/org.scriptura.Scriptura.flatpak`

Commit your tree first — the manifest uses the local **git** source (`branch: main`), so only committed files are packaged.

## Install on Bazzite (exact steps)

1. Copy `org.scriptura.Scriptura.flatpak` onto the Bazzite machine (USB, `scp`, download from GitHub Releases / artifact).
2. In a terminal:

```bash
flatpak install --user --bundle org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

3. Optional: add a menu entry is automatic after install. To grant/check device access:

```bash
flatpak info --show-permissions org.scriptura.Scriptura
# Expect device=all (USB scanners). To override later:
# flatpak override --user --device=all org.scriptura.Scriptura
```

4. Scanner smoke (optional):

```bash
flatpak run --command=scanimage org.scriptura.Scriptura -L
```

## Permissions (finish-args)

| Permission | Why |
|------------|-----|
| Wayland / X11 / dri | GUI + GPU |
| cups | Print |
| network | Extra OCR packs / updates |
| xdg-documents, download, pictures | Common PDF locations |
| FileChooser / Documents portals | Open/Save dialogs |
| **device=all** | SANE USB / local scanners |
| `TESSDATA_PREFIX=/app/share/tessdata` | Bundled eng+deu |
| `SANE_CONFIG_DIR=/app/etc/sane.d` | In-app SANE config |

## Windows note

WIA remains a stub in-app. Flatpak is Linux-only.
