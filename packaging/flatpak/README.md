# Scriptura Flatpak (draft)

App ID: **`org.scriptura.Scriptura`**

## Goals

- First-class on **Bazzite / Silverblue** immutable desktops
- Lean base: app + MuPDF + Tesseract + **eng/deu** tessdata only
- Extra OCR languages downloaded to app data (`XDG_DATA_HOME/scriptura/tessdata`)
- SANE scanner access documented and tested on real hardware

## Files

| File | Role |
|------|------|
| `org.scriptura.Scriptura.yml` | Draft manifest |
| `org.scriptura.Scriptura.desktop` | Desktop entry |
| `org.scriptura.Scriptura.metainfo.xml` | AppStream (draft) |

## Permissions (draft)

- X11/Wayland, GPU (`dri`), Cups print
- `xdg-documents` / `xdg-download`
- Network (OCR pack download)
- `--device=all` for SANE (narrow after Bazzite device testing)

## Build status

**Not production-ready.** The module installs a placeholder binary so the manifest layout can be reviewed. Next steps:

1. Wire `flatpak-builder` Rust/Node modules (or prebuilt release artifact).
2. Bundle `tesseract` + `eng`/`deu` traineddata under `/app/share/tessdata`.
3. Test SANE on Bazzite with a physical scanner; tighten device permissions.
4. AGPL corresponding-source offer in About + Flathub listing.

## Windows note

WIA remains a stub in-app; Flatpak is Linux-only. Windows MSI/MSIX is a separate packaging track.
