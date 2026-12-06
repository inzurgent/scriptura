#!/bin/sh
# Scriptura Flatpak entrypoint — Bazzite / Plasma / NVIDIA.
#
# History:
# - Native Wayland + WebKit → Gdk Error 71 (dmabuf/explicit sync)
# - X11-only sockets → Failed to initialize GTK (no display)
# - Wayland+X11 but unset WAYLAND_DISPLAY + GDK_BACKEND=x11 → still
#   Failed to initialize GTK on Plasma (XWayland not usable; Wayland was)
#
# Strategy: keep the compositor Wayland provides. Mitigate WebKit Error 71
# with DMABUF/NVIDIA env — do NOT strip WAYLAND_DISPLAY.

export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export __NV_DISABLE_EXPLICIT_SYNC=1

# Prefer xdg-desktop-portal file dialogs so Gtk does not probe host mounts
# under /run/media (avoids "Failed to measure available space" spam).
export GTK_USE_PORTAL="${GTK_USE_PORTAL:-1}"

# Pick a backend that matches an available display. Never force x11 when
# only Wayland works; never clear WAYLAND_DISPLAY.
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  export GDK_BACKEND=wayland
elif [ -n "${DISPLAY:-}" ]; then
  export GDK_BACKEND=x11
else
  # Last resort: let GTK probe.
  unset GDK_BACKEND
fi

# Diagnostics (harmless): helps `flatpak run -v` / user bug reports.
echo "scriptura-wrapper: DISPLAY=${DISPLAY-} WAYLAND_DISPLAY=${WAYLAND_DISPLAY-} GDK_BACKEND=${GDK_BACKEND-}" >&2

exec /app/bin/scriptura-bin "$@"
