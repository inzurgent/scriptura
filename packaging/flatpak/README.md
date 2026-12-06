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

1. Get the bundle (~50 MB):
   - Project artifact: `org.scriptura.Scriptura.flatpak` (from agent store `artifacts/`), **or**
   - Rebuild: `./packaging/flatpak/build.sh` after cloning https://github.com/inzurgent/scriptura
2. Copy the file onto the Bazzite machine (USB / `scp` / download).
3. Install & run:

```bash
flatpak install --user --bundle org.scriptura.Scriptura.flatpak
flatpak run org.scriptura.Scriptura
```

4. Check scanner permissions (menu entry appears automatically after install):

```bash
flatpak info --show-permissions org.scriptura.Scriptura
# Expect devices=…;all;
# If needed:
flatpak override --user --device=all org.scriptura.Scriptura
```

5. Scanner smoke (optional):

```bash
flatpak run --command=scanimage org.scriptura.Scriptura -L
flatpak run --command=tesseract org.scriptura.Scriptura --list-langs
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
