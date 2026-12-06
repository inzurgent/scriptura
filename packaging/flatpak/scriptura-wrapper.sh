#!/bin/sh
# Scriptura Flatpak entrypoint — Bazzite / Plasma / NVIDIA.
#
# Goals:
# 1) GTK must see a display (needs Wayland *and* X11 sockets in the Flatpak
#    so XWayland works on Plasma Wayland).
# 2) Avoid WebKitGTK Wayland Error 71 — prefer X11/XWayland when DISPLAY is set.
#
# Manifest grants --socket=wayland and --socket=x11. We only strip Wayland
# from the *process* env when an X11 display is available.

export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
export WEBKIT_DISABLE_COMPOSITING_MODE="${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
export __NV_DISABLE_EXPLICIT_SYNC="${__NV_DISABLE_EXPLICIT_SYNC:-1}"

if [ -n "${DISPLAY:-}" ]; then
  # Prefer X11 / XWayland (avoids Gdk Error 71 on NVIDIA Wayland).
  unset WAYLAND_DISPLAY
  unset WAYLAND_SOCKET
  unset WAYLAND_DISPLAY_PRIMARY
  export GDK_BACKEND=x11
else
  # No X11 display — stay on Wayland if present (pure Wayland hosts).
  export GDK_BACKEND="${GDK_BACKEND:-wayland}"
fi

exec /app/bin/scriptura-bin "$@"
