#!/bin/sh
# Scriptura Flatpak entrypoint — force X11/XWayland on Bazzite / NVIDIA.
#
# Host Wayland + WebKitGTK causes instant quit:
#   Gdk-Message: Error 71 (Protocol error) dispatching to Wayland display.
# GDK_BACKEND=x11 alone is NOT enough while WAYLAND_DISPLAY is set / Wayland
# socket is granted — GTK still prefers Wayland. Strip Wayland from the env.

# Deny Wayland to this process (manifest also omits --socket=wayland).
unset WAYLAND_DISPLAY
unset WAYLAND_SOCKET
unset WAYLAND_DISPLAY_PRIMARY

export GDK_BACKEND=x11
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export __NV_DISABLE_EXPLICIT_SYNC=1

exec /app/bin/scriptura-bin "$@"
