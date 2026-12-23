#!/usr/bin/env bash
set -euo pipefail

# User-local uninstaller for the portable Chavanni Linux bundle.
# Removes ONLY the application files, desktop entry, autostart entry, and icons.
# NEVER touches ~/.local/share/chavanni or ~/.config/chavanni.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFIX="${HOME}/.local/opt/chavanni"

# If invoked from inside an installed prefix (e.g., ~/.local/opt/chavanni/uninstall.sh),
# default to uninstalling that prefix unless --prefix is explicitly given.
if [[ -x "$SCRIPT_DIR/bin/chavanni-desktop" && ! -f "$SCRIPT_DIR/install.sh" ]]; then
  PREFIX="$SCRIPT_DIR"
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix)
      PREFIX="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: uninstall.sh [--prefix DIR]

Removes the user-local Chavanni application, desktop entry, autostart entry,
and icons. Personal portfolio data in ~/.local/share/chavanni and
~/.config/chavanni is NEVER touched.
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
APPS_DIR="$XDG_DATA_HOME/applications"
ICONS_DIR="$XDG_DATA_HOME/icons/hicolor"
AUTOSTART_FILE="$XDG_CONFIG_HOME/autostart/chavanni.desktop"

expand_tilde() {
  local p="$1"
  if [[ "$p" == "~" ]]; then
    printf '%s' "$HOME"
  elif [[ "$p" == "~/"* ]]; then
    printf '%s' "$HOME/${p#\~/}"
  else
    printf '%s' "$p"
  fi
}

DATA_DIR="$(expand_tilde "${CHAVANNI_DATA_DIR:-$XDG_DATA_HOME/chavanni}")"
CONFIG_DIR="$(expand_tilde "${CHAVANNI_CONFIG_DIR:-$XDG_CONFIG_HOME/chavanni}")"
MARKER_FILE=".chavanni-desktop-install"

canonical_path() {
  local target="$1"
  if command -v realpath >/dev/null 2>&1 && realpath -m "$target" >/dev/null 2>&1; then
    realpath -m "$target"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import os, sys; print(os.path.realpath(os.path.abspath(sys.argv[1])))' "$target"
  else
    echo "Error: Neither realpath -m nor python3 is available to validate prefix path." >&2
    exit 1
  fi
}

paths_overlap() {
  local a="${1%/}"
  local b="${2%/}"
  [[ -z "$a" ]] && a="/"
  [[ -z "$b" ]] && b="/"
  if [[ "$a" == "$b" || "$a" == "/" || "$b" == "/" ]]; then
    return 0
  fi
  [[ "$a" == "$b"/* || "$b" == "$a"/* ]]
}

PREFIX="$(expand_tilde "$PREFIX")"
RESOLVED_PREFIX="$(canonical_path "$PREFIX")"
RESOLVED_HOME="$(canonical_path "$HOME")"

if [[ "$RESOLVED_PREFIX" == "/" || "$RESOLVED_PREFIX" == "$RESOLVED_HOME" || "$RESOLVED_HOME" == "$RESOLVED_PREFIX"/* ]]; then
  echo "Error: Refusing to remove unsafe prefix: $RESOLVED_PREFIX" >&2
  exit 1
fi

PROTECTED_DIRS=(
  "$XDG_DATA_HOME/chavanni"
  "$XDG_CONFIG_HOME/chavanni"
  "$HOME/.local/share/chavanni"
  "$HOME/.config/chavanni"
  "$DATA_DIR"
  "$CONFIG_DIR"
)

for protected in "${PROTECTED_DIRS[@]}"; do
  RESOLVED_PROTECTED="$(canonical_path "$protected")"
  if paths_overlap "$RESOLVED_PREFIX" "$RESOLVED_PROTECTED"; then
    echo "Error: Refusing to remove prefix ($RESOLVED_PREFIX) that overlaps Chavanni data/config directory ($RESOLVED_PROTECTED)." >&2
    exit 1
  fi
done

if [[ -e "$RESOLVED_PREFIX" ]]; then
  if [[ ! -d "$RESOLVED_PREFIX" || ! -f "$RESOLVED_PREFIX/$MARKER_FILE" ]]; then
    echo "Error: Refusing to delete $RESOLVED_PREFIX because it does not contain $MARKER_FILE." >&2
    echo "Only directories created by Chavanni's install.sh can be removed automatically." >&2
    exit 1
  fi
fi

echo "==> Removing Chavanni desktop entry and autostart entry..."
rm -f "$APPS_DIR/chavanni.desktop"
rm -f "$AUTOSTART_FILE"

echo "==> Removing user-installed Chavanni icons..."
for sz in 16 32 48 128 256 512; do
  rm -f "$ICONS_DIR/${sz}x${sz}/apps/chavanni.png"
done
rm -f "$ICONS_DIR/scalable/apps/chavanni.svg"

if [[ -d "$RESOLVED_PREFIX" ]]; then
  echo "==> Removing application directory: $RESOLVED_PREFIX"
  rm -rf "$RESOLVED_PREFIX"
else
  echo "==> Application directory not found ($RESOLVED_PREFIX); skipping."
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$ICONS_DIR" >/dev/null 2>&1 || true
fi

cat <<EOF

Chavanni has been uninstalled.

Your personal portfolio data, backups, and settings were NOT touched and remain safely at:
  Data & backups: $DATA_DIR
  Configuration:  $CONFIG_DIR
EOF
