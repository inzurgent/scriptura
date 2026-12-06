#!/bin/sh
# Scriptura Flatpak entrypoint — Bazzite / Plasma / NVIDIA.
#
# History:
# - Native Wayland + WebKit → Gdk Error 71 (dmabuf/explicit sync)
# - X11-only sockets → Failed to initialize GTK (no display)
# - Wayland+X11 but unset WAYLAND_DISPLAY + GDK_BACKEND=x11 → still
#   Failed to initialize GTK on Plasma (XWayland not usable; Wayland was)
# - Gtk "Failed to measure available space" for /run/media/* → host volume
#   monitors over session-bus; use local/unix GIO + filter residual warnings
#
# Strategy: keep the compositor Wayland provides. Mitigate WebKit Error 71
# with DMABUF/NVIDIA env — do NOT strip WAYLAND_DISPLAY.

export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export __NV_DISABLE_EXPLICIT_SYNC=1

# Prefer xdg-desktop-portal file dialogs.
export GTK_USE_PORTAL="${GTK_USE_PORTAL:-1}"

# Do not use GVFS / udisks2 volume monitors that list host /run/media mounts
# (Gtk then fails G_FILE_ATTRIBUTE_FILESYSTEM_FREE → noisy warnings).
export GIO_USE_VFS="${GIO_USE_VFS:-local}"
export GIO_USE_VOLUME_MONITOR="${GIO_USE_VOLUME_MONITOR:-unix}"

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
echo "scriptura-wrapper: DISPLAY=${DISPLAY-} WAYLAND_DISPLAY=${WAYLAND_DISPLAY-} GDK_BACKEND=${GDK_BACKEND-} GIO_USE_VFS=${GIO_USE_VFS-} GIO_USE_VOLUME_MONITOR=${GIO_USE_VOLUME_MONITOR-}" >&2

# Drop residual Gtk/GLib mount free-space spam if anything still probes.
# Line-buffered so crash output is not delayed.
filter_stderr() {
  # BusyBox/coreutils both support -v for invert match.
  if command -v grep >/dev/null 2>&1; then
    grep -v -E 'Failed to measure available space|The specified location is not supported|GVFS-WARNING.*gvfsd' || true
  else
    cat
  fi
}

if command -v stdbuf >/dev/null 2>&1; then
  exec /app/bin/scriptura-bin "$@" 2> >(stdbuf -oL -eL filter_stderr >&2)
else
  exec /app/bin/scriptura-bin "$@" 2> >(filter_stderr >&2)
fi
