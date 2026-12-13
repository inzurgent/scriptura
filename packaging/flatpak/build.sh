#!/usr/bin/env bash
# Build an installable Scriptura .flatpak for Bazzite / Flatpak Linux.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FP="$ROOT/packaging/flatpak"
BUILD_DIR="${FLATPAK_BUILD_DIR:-$FP/.build}"
REPO_DIR="${FLATPAK_REPO_DIR:-$FP/.repo}"
MANIFEST="$FP/org.scriptura.Scriptura.yml"
APP_ID="org.scriptura.Scriptura"

# Version from Cargo.toml (strip quotes)
VERSION=$(grep '^version' "$ROOT/src-tauri/Cargo.toml" | head -1 | sed 's/.*"\(.*\)".*/\1/')
ARCH="amd64"
BUNDLE="${FLATPAK_BUNDLE:-$FP/Scriptura_${VERSION}_${ARCH}.flatpak}"

cd "$ROOT"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "warning: working tree has uncommitted changes; Flatpak git source uses committed files only" >&2
fi

echo "==> Ensuring Flathub + GNOME 49 SDK (user install)"
flatpak remote-add --if-not-exists --user flathub https://flathub.org/repo/flathub.flatpakrepo
flatpak install --user --noninteractive flathub \
  org.gnome.Platform//49 \
  org.gnome.Sdk//49 \
  org.freedesktop.Sdk.Extension.rust-stable//25.08 \
  org.freedesktop.Sdk.Extension.node22//25.08 \
  org.freedesktop.Sdk.Extension.llvm21//25.08

echo "==> Patching manifest to use local dir source"
# Replace the archive source (placeholder sha256) with a local dir source.
# This avoids the stale-checksum problem — the tarball changes on every push.
MANIFEST_PATCHED="$FP/.org.scriptura.Scriptura.patched.yml"
cp "$MANIFEST" "$MANIFEST_PATCHED"
python3 -c "import re; t=open('$MANIFEST_PATCHED').read(); t=re.sub(r'      # GitHub tarball.*?sha256: [0-9a-f]+', '      # Local dir source — build.sh runs from repo root.\n      - type: dir\n        path: ../..', t, flags=re.DOTALL); open('$MANIFEST_PATCHED','w').write(t)"
echo "Patched manifest"
grep -A1 'type: dir' "$MANIFEST_PATCHED" || { echo 'ERROR: manifest patch failed'; exit 1; }
MANIFEST="$MANIFEST_PATCHED"

echo "==> flatpak-builder"
mkdir -p "$REPO_DIR"
FB_ARGS=(--user --disable-rofiles-fuse --repo="$REPO_DIR")
# Default: force-clean. Set FLATPAK_FORCE_CLEAN=0 to reuse module cache (faster rebuilds).
if [[ "${FLATPAK_FORCE_CLEAN:-1}" != "0" ]]; then
  FB_ARGS+=(--force-clean)
  rm -rf "$BUILD_DIR"
fi
flatpak-builder "${FB_ARGS[@]}" "$BUILD_DIR" "$MANIFEST"

echo "==> bundle $BUNDLE"
rm -f "$BUNDLE"
flatpak build-bundle "$REPO_DIR" "$BUNDLE" "$APP_ID"

SIZE="$(du -h "$BUNDLE" | awk '{print $1}')"
echo "==> Built $BUNDLE ($SIZE)"
echo "Install on Bazzite:"
echo "  flatpak install --user --bundle $BUNDLE"
echo "  flatpak run $APP_ID"
