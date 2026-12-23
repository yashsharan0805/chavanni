#!/usr/bin/env bash
set -euo pipefail

# User-local installer for the portable Chavanni Linux bundle (.tar.gz).
# Never requires sudo. Installs into ~/.local/opt/chavanni by default.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFIX="${HOME}/.local/opt/chavanni"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix)
      PREFIX="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: install.sh [--prefix DIR]

Installs Chavanni for the current user without requiring sudo.
Default install directory: ~/.local/opt/chavanni
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -x "$SCRIPT_DIR/bin/chavanni-desktop" ]] || [[ ! -d "$SCRIPT_DIR/python" ]]; then
  echo "Error: Run install.sh from the extracted Chavanni portable bundle directory." >&2
  exit 1
fi

XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
APPS_DIR="$XDG_DATA_HOME/applications"
ICONS_DIR="$XDG_DATA_HOME/icons/hicolor"
MARKER_FILE=".chavanni-desktop-install"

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
RESOLVED_SCRIPT_DIR="$(canonical_path "$SCRIPT_DIR")"

if [[ "$RESOLVED_PREFIX" == "/" || "$RESOLVED_PREFIX" == "$RESOLVED_HOME" || "$RESOLVED_HOME" == "$RESOLVED_PREFIX"/* ]]; then
  echo "Error: Refusing to install into unsafe prefix: $RESOLVED_PREFIX" >&2
  exit 1
fi

if paths_overlap "$RESOLVED_PREFIX" "$RESOLVED_SCRIPT_DIR"; then
  echo "Error: Refusing to install into prefix ($RESOLVED_PREFIX) that overlaps the installer bundle directory ($RESOLVED_SCRIPT_DIR)." >&2
  exit 1
fi

PROTECTED_DIRS=(
  "$XDG_DATA_HOME/chavanni"
  "$XDG_CONFIG_HOME/chavanni"
  "$HOME/.local/share/chavanni"
  "$HOME/.config/chavanni"
)
if [[ -n "${CHAVANNI_DATA_DIR:-}" ]]; then
  PROTECTED_DIRS+=("$(expand_tilde "$CHAVANNI_DATA_DIR")")
fi
if [[ -n "${CHAVANNI_CONFIG_DIR:-}" ]]; then
  PROTECTED_DIRS+=("$(expand_tilde "$CHAVANNI_CONFIG_DIR")")
fi

for protected in "${PROTECTED_DIRS[@]}"; do
  RESOLVED_PROTECTED="$(canonical_path "$protected")"
  if paths_overlap "$RESOLVED_PREFIX" "$RESOLVED_PROTECTED"; then
    echo "Error: Refusing to install into prefix ($RESOLVED_PREFIX) that overlaps Chavanni data/config directory ($RESOLVED_PROTECTED)." >&2
    exit 1
  fi
done

echo "==> Installing Chavanni to $RESOLVED_PREFIX..."
mkdir -p "$(dirname "$RESOLVED_PREFIX")"

# Replace previous installation cleanly if upgrading in place, requiring our install marker.
if [[ -e "$RESOLVED_PREFIX" ]]; then
  if [[ ! -d "$RESOLVED_PREFIX" || ! -f "$RESOLVED_PREFIX/$MARKER_FILE" ]]; then
    echo "Error: Refusing to delete existing directory $RESOLVED_PREFIX because it does not contain $MARKER_FILE." >&2
    echo "Choose an empty --prefix directory or remove the unrelated directory manually." >&2
    exit 1
  fi
  rm -rf "$RESOLVED_PREFIX"
fi
mkdir -p "$RESOLVED_PREFIX"

cp -a "$SCRIPT_DIR/bin" "$RESOLVED_PREFIX/bin"
cp -a "$SCRIPT_DIR/python" "$RESOLVED_PREFIX/python"
cp -a "$SCRIPT_DIR/share" "$RESOLVED_PREFIX/share"
if [[ -f "$SCRIPT_DIR/uninstall.sh" ]]; then
  cp -a "$SCRIPT_DIR/uninstall.sh" "$RESOLVED_PREFIX/uninstall.sh"
  chmod +x "$RESOLVED_PREFIX/uninstall.sh"
fi
printf 'chavanni-desktop-install\n' > "$RESOLVED_PREFIX/$MARKER_FILE"

echo "==> Installing icons to $ICONS_DIR..."
mkdir -p "$ICONS_DIR"
if [[ -d "$SCRIPT_DIR/share/icons/hicolor" ]]; then
  cp -a "$SCRIPT_DIR/share/icons/hicolor/." "$ICONS_DIR/"
fi

xdg_escape_tryexec() {
  local s="$1"
  s="${s//\\/\\\\}"
  printf '%s' "$s"
}

xdg_quote_exec() {
  local s="$1"
  s="${s//\\/\\\\\\\\}"
  s="${s//\"/\\\\\"}"
  s="${s//\`/\\\\\`}"
  s="${s//\$/\\\\\$}"
  s="${s//%/%%}"
  printf '"%s"' "$s"
}

echo "==> Installing desktop entry to $APPS_DIR/chavanni.desktop..."
mkdir -p "$APPS_DIR"
EXEC_PATH="$RESOLVED_PREFIX/bin/chavanni-desktop"
QUOTED_EXEC_PATH="$(xdg_quote_exec "$EXEC_PATH")"
ESCAPED_TRYEXEC_PATH="$(xdg_escape_tryexec "$EXEC_PATH")"
cat > "$APPS_DIR/chavanni.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Chavanni
Comment=Local-first Indian stocks and mutual funds portfolio and tax workbench
Exec=$QUOTED_EXEC_PATH
TryExec=$ESCAPED_TRYEXEC_PATH
Icon=chavanni
Terminal=false
Categories=Office;Finance;
StartupNotify=true
StartupWMClass=chavanni-desktop
EOF
chmod 0644 "$APPS_DIR/chavanni.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$ICONS_DIR" >/dev/null 2>&1 || true
fi

cat <<EOF

Chavanni has been installed!

  Launch from your application menu ("Chavanni"), or run:
    $EXEC_PATH

  To uninstall later (your portfolio data will NOT be deleted):
    $RESOLVED_PREFIX/uninstall.sh
EOF
