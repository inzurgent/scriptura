#!/usr/bin/env bash
# Build an installable Scriptura .flatpak for Bazzite / Flatpak Linux.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FP="$ROOT/packaging/flatpak"
BUILD_DIR="${FLATPAK_BUILD_DIR:-$FP/.build}"
REPO_DIR="${FLATPAK_REPO_DIR:-$FP/.repo}"
BUNDLE="${FLATPAK_BUNDLE:-$FP/org.scriptura.Scriptura.flatpak}"
MANIFEST="$FP/org.scriptura.Scriptura.yml"
APP_ID="org.scriptura.Scriptura"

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

echo "==> flatpak-builder"
rm -rf "$BUILD_DIR"
mkdir -p "$REPO_DIR"
flatpak-builder \
  --user \
  --force-clean \
  --disable-rofiles-fuse \
  --repo="$REPO_DIR" \
  "$BUILD_DIR" \
  "$MANIFEST"

echo "==> bundle $BUNDLE"
rm -f "$BUNDLE"
flatpak build-bundle "$REPO_DIR" "$BUNDLE" "$APP_ID"

SIZE="$(du -h "$BUNDLE" | awk '{print $1}')"
echo "==> Built $BUNDLE ($SIZE)"
echo "Install on Bazzite:"
echo "  flatpak install --user --bundle $BUNDLE"
echo "  flatpak run $APP_ID"
