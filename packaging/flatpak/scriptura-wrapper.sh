#!/bin/sh
# Scriptura Flatpak entrypoint — survive Bazzite / NVIDIA / Wayland.
#
# Without this, Tauri/WebKitGTK often dies immediately with:
#   Gdk-Message: Error 71 (Protocol error) dispatching to Wayland display.
# See: https://github.com/tauri-apps/tauri/issues/10702
#      https://github.com/ublue-os/bazzite/issues/3539
#
# Defaults (overridable via flatpak override --env=...):
#   GDK_BACKEND=x11                          → XWayland (most reliable on Bazzite)
#   WEBKIT_DISABLE_DMABUF_RENDERER=1         → avoid dmabuf/explicit-sync crash
#   __NV_DISABLE_EXPLICIT_SYNC=1             → NVIDIA Wayland quirk
#   WEBKIT_DISABLE_COMPOSITING_MODE=1        → extra WebKit stability

: "${GDK_BACKEND:=x11}"
: "${WEBKIT_DISABLE_DMABUF_RENDERER:=1}"
: "${WEBKIT_DISABLE_COMPOSITING_MODE:=1}"
: "${__NV_DISABLE_EXPLICIT_SYNC:=1}"

export GDK_BACKEND
export WEBKIT_DISABLE_DMABUF_RENDERER
export WEBKIT_DISABLE_COMPOSITING_MODE
export __NV_DISABLE_EXPLICIT_SYNC

exec /app/bin/scriptura-bin "$@"
