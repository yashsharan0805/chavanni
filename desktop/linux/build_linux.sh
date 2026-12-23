#!/usr/bin/env bash
set -euo pipefail

# Build portable Chavanni Linux bundle (.tar.gz) and Debian package (.deb, when dpkg-deb is available).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

SKIP_FRONTEND=0
TAR_ONLY=0
OUTPUT_DIR="$REPO_ROOT/dist/linux"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-frontend)
      SKIP_FRONTEND=1
      shift
      ;;
    --tar-only)
      TAR_ONLY=1
      shift
      ;;
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: build_linux.sh [options]
  --skip-frontend      Skip `pnpm --dir frontend build` (use existing src/chavanni/web/static)
  --tar-only           Build only the portable .tar.gz archive (skip .deb even if dpkg-deb exists)
  --output-dir <dir>   Output directory (default: dist/linux)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Error: build_linux.sh must be run on Linux." >&2
  exit 1
fi

# 1. Read version from src/chavanni/__init__.py
VERSION="$(sed -nE 's/^__version__[[:space:]]*=[[:space:]]*"([^"]+)"/\1/p' "$REPO_ROOT/src/chavanni/__init__.py" | head -n 1)"
if [[ -z "$VERSION" ]]; then
  echo "Error: Could not read __version__ from src/chavanni/__init__.py" >&2
  exit 1
fi

echo "==> Building Chavanni v$VERSION for Linux x86_64"
echo "    Output directory: $OUTPUT_DIR"

mkdir -p "$OUTPUT_DIR"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

# 2. Build frontend (unless --skip-frontend) and wheel
if [[ "$SKIP_FRONTEND" -eq 0 ]]; then
  echo "==> Building frontend..."
  pnpm --dir "$REPO_ROOT/frontend" build
else
  echo "==> Skipping frontend build (--skip-frontend)"
fi

if [[ ! -f "$REPO_ROOT/src/chavanni/web/static/index.html" ]]; then
  echo "Error: src/chavanni/web/static/index.html is missing. Run without --skip-frontend." >&2
  exit 1
fi

echo "==> Building chavanni wheel..."
mkdir -p "$STAGE_DIR/wheels"
(cd "$REPO_ROOT" && uv build --wheel --out-dir "$STAGE_DIR/wheels")
WHEEL_PATH="$(ls "$STAGE_DIR/wheels"/chavanni-*.whl | head -n 1)"
if [[ ! -f "$WHEEL_PATH" ]]; then
  echo "Error: Built wheel not found in $STAGE_DIR/wheels" >&2
  exit 1
fi

# 3. Locate uv standalone Python 3.12 x86_64 and copy into staged bundle python/
echo "==> Locating uv managed Python 3.12..."
FOUND_PY="$(cd "$REPO_ROOT" && uv python find 3.12 --managed-python)"
REAL_PY="$(readlink -f "$FOUND_PY")"
PY_ROOT="$(cd "$(dirname "$REAL_PY")/.." && pwd)"
echo "    Found Python root: $PY_ROOT"

if command -v file >/dev/null 2>&1; then
  if ! file "$REAL_PY" | grep -q "x86-64"; then
    echo "Error: Expected x86-64 Python binary, got: $(file "$REAL_PY")" >&2
    exit 1
  fi
fi

BUNDLE_NAME="Chavanni-${VERSION}-linux-x86_64"
BUNDLE_DIR="$STAGE_DIR/$BUNDLE_NAME"
mkdir -p "$BUNDLE_DIR/bin" "$BUNDLE_DIR/share/applications" "$BUNDLE_DIR/share/icons/hicolor/scalable/apps"

BUNDLED_PY_ROOT="$BUNDLE_DIR/python"
echo "==> Copying standalone Python into staged bundle (python/)..."
cp -a "$PY_ROOT" "$BUNDLED_PY_ROOT"
BUNDLED_PYTHON="$BUNDLED_PY_ROOT/bin/python3.12"

# 4. Remove EXTERNALLY-MANAGED, export locked production deps, and install into bundled Python
rm -f "$BUNDLED_PY_ROOT/lib/python3.12/EXTERNALLY-MANAGED"

echo "==> Exporting locked production dependencies..."
(cd "$REPO_ROOT" && uv export --locked --no-dev --no-emit-project --no-hashes -o "$STAGE_DIR/requirements.txt")

echo "==> Installing dependencies and chavanni wheel into bundled Python..."
uv pip install \
  --python "$BUNDLED_PYTHON" \
  --break-system-packages \
  --link-mode=copy \
  --no-deps \
  --no-compile \
  -r "$STAGE_DIR/requirements.txt"

uv pip install \
  --python "$BUNDLED_PYTHON" \
  --break-system-packages \
  --link-mode=copy \
  --no-deps \
  --no-compile \
  "$WHEEL_PATH"

# 5. Trim unneeded stdlib bloat while preserving ALL license files (LICENSE*, COPYING*, NOTICE*, PDFium)
echo "==> Trimming unneeded stdlib bloat and __pycache__..."
rm -rf \
  "$BUNDLED_PY_ROOT/lib/python3.12/test" \
  "$BUNDLED_PY_ROOT/lib/python3.12/idlelib" \
  "$BUNDLED_PY_ROOT/lib/python3.12/tkinter" \
  "$BUNDLED_PY_ROOT/lib/python3.12/turtledemo" \
  "$BUNDLED_PY_ROOT/lib/python3.12/ensurepip" \
  "$BUNDLED_PY_ROOT/lib/libtcl"* \
  "$BUNDLED_PY_ROOT/lib/libtk"* \
  "$BUNDLED_PY_ROOT/lib/itcl"* \
  "$BUNDLED_PY_ROOT/lib/thread"* \
  "$BUNDLED_PY_ROOT/lib/tcl"* \
  "$BUNDLED_PY_ROOT/lib/tk"* \
  "$BUNDLED_PY_ROOT/lib/python3.12/lib-dynload/_tkinter"* \
  "$BUNDLED_PY_ROOT/include" \
  "$BUNDLED_PY_ROOT/share" \
  "$BUNDLED_PY_ROOT/lib/pkgconfig"

# Remove pip/chavanni/entry-point wrapper scripts with hardcoded build paths,
# keeping only python3.12 and its python/python3 symlinks.
find "$BUNDLED_PY_ROOT/bin" -mindepth 1 -maxdepth 1 \
  ! -name "python3.12" ! -name "python3" ! -name "python" \
  -exec rm -rf {} +

find "$BUNDLED_PY_ROOT" -type d -name "__pycache__" -prune -exec rm -rf {} +
find "$BUNDLED_PY_ROOT" -type f \( -name "*.pyc" -o -name "*.pyo" \) -delete

# 6. Compile native GTK3 launcher
echo "==> Compiling desktop/linux/chavanni-desktop.c..."
if ! pkg-config --exists gtk+-3.0; then
  echo "Error: gtk+-3.0 development headers not found (install libgtk-3-dev / gtk3)." >&2
  exit 1
fi

# shellcheck disable=SC2046
gcc -O2 -Wall -Wextra -Werror=implicit-function-declaration \
  $(pkg-config --cflags gtk+-3.0) \
  "$SCRIPT_DIR/chavanni-desktop.c" \
  -o "$BUNDLE_DIR/bin/chavanni-desktop" \
  $(pkg-config --libs gtk+-3.0) \
  -ldl
chmod 0755 "$BUNDLE_DIR/bin/chavanni-desktop"

# 7. Generate hicolor PNGs (16, 32, 48, 128, 256, 512) + scalable SVG
echo "==> Generating Linux hicolor icons..."
"$REPO_ROOT/desktop/scripts/generate_icons.sh" --linux-only --out-dir "$BUNDLE_DIR/share/icons"
cp "$REPO_ROOT/desktop/assets/chavanni-icon.svg" \
  "$BUNDLE_DIR/share/icons/hicolor/scalable/apps/chavanni.svg"

# 8. Render chavanni.desktop and validate with desktop-file-validate (if installed)
echo "==> Rendering and validating chavanni.desktop..."
cp "$SCRIPT_DIR/chavanni.desktop.template" \
  "$BUNDLE_DIR/share/applications/chavanni.desktop.template"
sed "s|@EXEC_PATH@|/opt/chavanni/bin/chavanni-desktop|g" \
  "$SCRIPT_DIR/chavanni.desktop.template" \
  > "$BUNDLE_DIR/share/applications/chavanni.desktop"

if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$BUNDLE_DIR/share/applications/chavanni.desktop"
  echo "    desktop-file-validate: OK"
else
  echo "    Note: desktop-file-validate not installed; skipping validation."
fi

# 9. Audit ELF shared library dependencies
echo "==> Auditing ELF shared library dependencies of bin/chavanni-desktop..."
if command -v readelf >/dev/null 2>&1; then
  echo "    readelf -d (NEEDED):"
  readelf -d "$BUNDLE_DIR/bin/chavanni-desktop" | grep '(NEEDED)' | sed 's/^/      /' || true
fi
if command -v ldd >/dev/null 2>&1; then
  echo "    ldd:"
  ldd "$BUNDLE_DIR/bin/chavanni-desktop" | sed 's/^/      /' || true
fi

# 10. Package portable .tar.gz
cp "$SCRIPT_DIR/install.sh" "$BUNDLE_DIR/install.sh"
cp "$SCRIPT_DIR/uninstall.sh" "$BUNDLE_DIR/uninstall.sh"
chmod 0755 "$BUNDLE_DIR/install.sh" "$BUNDLE_DIR/uninstall.sh"
printf 'chavanni-desktop-install\n' > "$BUNDLE_DIR/.chavanni-desktop-install"

cat > "$BUNDLE_DIR/README.txt" <<EOF
Chavanni v${VERSION} for Linux (x86_64)
=====================================

To install for your user (no sudo required):
  ./install.sh

  This installs Chavanni into ~/.local/opt/chavanni and adds a "Chavanni"
  application launcher to your desktop menu.

Or run directly without installing:
  ./bin/chavanni-desktop

To uninstall:
  ~/.local/opt/chavanni/uninstall.sh

Your data stays on your machine:
  Uninstalling Chavanni leaves your portfolio database, backups, and settings
  untouched in:
    ~/.local/share/chavanni
    ~/.config/chavanni
EOF

TAR_NAME="${BUNDLE_NAME}.tar.gz"
TAR_PATH="$OUTPUT_DIR/$TAR_NAME"
rm -f "$TAR_PATH"

echo "==> Creating portable tarball: $TAR_PATH"
tar -C "$STAGE_DIR" -czf "$TAR_PATH" "$BUNDLE_NAME"

# 11. Build Debian .deb package if dpkg-deb is available and --tar-only was not set
DEB_PATH=""
if [[ "$TAR_ONLY" -eq 0 ]] && command -v dpkg-deb >/dev/null 2>&1; then
  echo "==> Staging Debian package tree..."
  DEB_STAGE="$STAGE_DIR/deb"
  mkdir -p \
    "$DEB_STAGE/DEBIAN" \
    "$DEB_STAGE/opt/chavanni" \
    "$DEB_STAGE/usr/bin" \
    "$DEB_STAGE/usr/share/applications" \
    "$DEB_STAGE/usr/share/icons/hicolor"

  cp -a "$BUNDLE_DIR/bin" "$DEB_STAGE/opt/chavanni/bin"
  cp -a "$BUNDLE_DIR/python" "$DEB_STAGE/opt/chavanni/python"
  cp -a "$BUNDLE_DIR/share" "$DEB_STAGE/opt/chavanni/share"

  ln -s /opt/chavanni/bin/chavanni-desktop "$DEB_STAGE/usr/bin/chavanni-desktop"
  cp "$BUNDLE_DIR/share/applications/chavanni.desktop" \
    "$DEB_STAGE/usr/share/applications/chavanni.desktop"
  chmod 0644 "$DEB_STAGE/usr/share/applications/chavanni.desktop"

  cp -a "$BUNDLE_DIR/share/icons/hicolor/." "$DEB_STAGE/usr/share/icons/hicolor/"

  INSTALLED_SIZE="$(du -sk "$DEB_STAGE/opt" "$DEB_STAGE/usr" | awk '{s+=$1} END {print s}')"
  sed \
    -e "s|@VERSION@|$VERSION|g" \
    -e "s|@INSTALLED_SIZE@|$INSTALLED_SIZE|g" \
    "$SCRIPT_DIR/debian/control.template" \
    > "$DEB_STAGE/DEBIAN/control"

  cp "$SCRIPT_DIR/debian/postinst" "$DEB_STAGE/DEBIAN/postinst"
  cp "$SCRIPT_DIR/debian/postrm" "$DEB_STAGE/DEBIAN/postrm"
  chmod 0755 "$DEB_STAGE/DEBIAN/postinst" "$DEB_STAGE/DEBIAN/postrm"

  DEB_NAME="${BUNDLE_NAME}.deb"
  DEB_PATH="$OUTPUT_DIR/$DEB_NAME"
  rm -f "$DEB_PATH"

  echo "==> Building Debian package: $DEB_PATH"
  dpkg-deb --build --root-owner-group "$DEB_STAGE" "$DEB_PATH"
elif [[ "$TAR_ONLY" -eq 1 ]]; then
  echo "==> Skipping .deb build (--tar-only)"
else
  echo "==> Note: dpkg-deb not found; skipping .deb build."
fi

echo ""
echo "==> Done!"
echo "    Tarball: $TAR_PATH ($(du -sh "$TAR_PATH" | awk '{print $1}'))"
if [[ -n "$DEB_PATH" && -f "$DEB_PATH" ]]; then
  echo "    Debian:  $DEB_PATH ($(du -sh "$DEB_PATH" | awk '{print $1}'))"
fi
