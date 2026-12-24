#!/usr/bin/env bash
set -euo pipefail

# Build, code-sign (hardened runtime, zero exception entitlements), package as DMG,
# and optionally notarize Chavanni.app for macOS Apple Silicon (arm64).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

SKIP_FRONTEND=0
SIGN_IDENTITY="${SIGN_IDENTITY:-}"
ADHOC=0
NOTARIZE=0
OUTPUT_DIR="$REPO_ROOT/dist/macos"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-frontend)
      SKIP_FRONTEND=1
      shift
      ;;
    --sign-identity)
      SIGN_IDENTITY="$2"
      ADHOC=0
      shift 2
      ;;
    --adhoc)
      ADHOC=1
      SIGN_IDENTITY="-"
      shift
      ;;
    --notarize)
      NOTARIZE=1
      shift
      ;;
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: build_macos.sh [options]
  --skip-frontend         Skip `pnpm --dir frontend build` (use existing src/chavanni/web/static)
  --sign-identity <id>    Code signing identity (default: auto-detect Developer ID Application)
  --adhoc                 Sign ad-hoc with "-" (disables hardened runtime, timestamp, and notarization)
  --notarize              Notarize and staple the output DMG via xcrun notarytool
  --output-dir <dir>      Output directory (default: dist/macos)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: build_macos.sh must be run on macOS." >&2
  exit 1
fi

# Auto-detect Developer ID Application certificate unless --adhoc or --sign-identity was given.
if [[ -z "$SIGN_IDENTITY" ]]; then
  DETECTED_ID="$(security find-identity -v -p codesigning | grep "Developer ID Application:" | head -n 1 | sed -E 's/.*"([^"]+)".*/\1/' || true)"
  if [[ -n "$DETECTED_ID" ]]; then
    SIGN_IDENTITY="$DETECTED_ID"
  else
    echo "Warning: No Developer ID Application identity found; falling back to ad-hoc signing (-)." >&2
    SIGN_IDENTITY="-"
    ADHOC=1
  fi
fi

if [[ "$SIGN_IDENTITY" == "-" ]]; then
  ADHOC=1
else
  ADHOC=0
fi

if [[ "$ADHOC" -eq 1 ]]; then
  if [[ "$NOTARIZE" -eq 1 ]]; then
    echo "Error: --notarize requires a Developer ID Application signing identity, not ad-hoc." >&2
    exit 1
  fi
fi

# 1. Read version from src/chavanni/__init__.py
VERSION="$(sed -nE 's/^__version__[[:space:]]*=[[:space:]]*"([^"]+)"/\1/p' "$REPO_ROOT/src/chavanni/__init__.py" | head -n 1)"
if [[ -z "$VERSION" ]]; then
  echo "Error: Could not read __version__ from src/chavanni/__init__.py" >&2
  exit 1
fi

echo "==> Building Chavanni v$VERSION for macOS arm64"
echo "    Signing identity: $SIGN_IDENTITY"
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

# 3. Locate uv standalone Python 3.12 arm64 and copy into Chavanni.app
echo "==> Locating uv managed Python 3.12..."
FOUND_PY="$(cd "$REPO_ROOT" && uv python find 3.12 --managed-python)"
REAL_PY="$(/usr/bin/python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$FOUND_PY")"
PY_ROOT="$(cd "$(dirname "$REAL_PY")/.." && pwd)"
echo "    Found Python root: $PY_ROOT"

if ! file "$REAL_PY" | grep -q "arm64"; then
  echo "Error: Expected arm64 Python binary, got: $(file "$REAL_PY")" >&2
  exit 1
fi

APP_DIR="$OUTPUT_DIR/Chavanni.app"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

BUNDLED_PY_ROOT="$APP_DIR/Contents/Resources/Python"
echo "==> Copying standalone Python into bundle (Contents/Resources/Python)..."
cp -a "$PY_ROOT" "$BUNDLED_PY_ROOT"
BUNDLED_PYTHON="$BUNDLED_PY_ROOT/bin/python3.12"

# 4. Remove EXTERNALLY-MANAGED marker
rm -f "$BUNDLED_PY_ROOT/lib/python3.12/EXTERNALLY-MANAGED"

# 5. Export locked production deps and install into bundled Python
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

# 6. Trim unneeded bloat while preserving all *.dist-info/LICENSE*, COPYING*, NOTICE*, pypdfium2* licenses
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

# Remove all wrapper scripts (which contain hardcoded build-path shebangs and unsigned executables)
# keeping only python3.12 and its python/python3 symlinks.
find "$BUNDLED_PY_ROOT/bin" -mindepth 1 -maxdepth 1 \
  ! -name "python3.12" ! -name "python3" ! -name "python" \
  -exec rm -rf {} +

find "$BUNDLED_PY_ROOT" -type d -name "__pycache__" -prune -exec rm -rf {} +
find "$BUNDLED_PY_ROOT" -type f \( -name "*.pyc" -o -name "*.pyo" \) -delete

# 7. Audit libpython3.12.dylib install name ID
LIBPYTHON="$BUNDLED_PY_ROOT/lib/libpython3.12.dylib"
if [[ -f "$LIBPYTHON" ]]; then
  CURRENT_ID="$(otool -D "$LIBPYTHON" | tail -n 1 | xargs)"
  echo "==> Auditing libpython3.12.dylib ID: $CURRENT_ID"
  if [[ "$CURRENT_ID" == /* ]]; then
    echo "    Rewriting absolute install name ID to @rpath/libpython3.12.dylib"
    chmod u+w "$LIBPYTHON"
    install_name_tool -id "@rpath/libpython3.12.dylib" "$LIBPYTHON"
  fi
  # Ensure bin/python3.12 does not reference an absolute build path for libpython3.12.dylib
  if otool -L "$BUNDLED_PYTHON" | grep -qE '^\s*/install/lib/libpython3\.12\.dylib'; then
    echo "    Rewriting libpython reference in python3.12"
    chmod u+w "$BUNDLED_PYTHON"
    install_name_tool -change "/install/lib/libpython3.12.dylib" "@executable_path/../lib/libpython3.12.dylib" "$BUNDLED_PYTHON"
  fi
fi

# 8. Compile native Swift launcher
echo "==> Compiling ChavanniLauncher.swift (arm64-apple-macos13.0)..."
swiftc -O \
  -target arm64-apple-macos13.0 \
  -framework Cocoa \
  -framework ServiceManagement \
  "$SCRIPT_DIR/ChavanniLauncher.swift" \
  -o "$APP_DIR/Contents/MacOS/Chavanni"

# 9. Generate icons into Contents/Resources
echo "==> Generating macOS app and tray icons..."
"$REPO_ROOT/desktop/scripts/generate_icons.sh" --macos --out-dir "$APP_DIR/Contents/Resources"

# 10. Render Info.plist
echo "==> Rendering Info.plist (v$VERSION)..."
sed "s/@VERSION@/$VERSION/g" "$SCRIPT_DIR/Info.plist.template" > "$APP_DIR/Contents/Info.plist"

# 11. Code Signing (inside-out; hardened runtime + timestamp only for non-adhoc builds)
# Hardened runtime enforces Library Validation, which rejects loading ad-hoc signed Python
# C extensions (.so/.dylib) because ad-hoc signatures have no Team ID.
xattr -cr "$APP_DIR"

CODESIGN_ARGS=(--force --sign "$SIGN_IDENTITY")
if [[ "$ADHOC" -eq 0 ]]; then
  echo "==> Signing Chavanni.app (inside-out, hardened runtime, zero entitlements)..."
  CODESIGN_ARGS+=(--options runtime --timestamp)
else
  echo "==> Signing Chavanni.app (inside-out, ad-hoc without hardened runtime)..."
fi

SIGNED_COUNT=0
while IFS= read -r -d '' bin_file; do
  if file -b "$bin_file" | grep -q "Mach-O"; then
    chmod u+w "$bin_file" 2>/dev/null || true
    codesign "${CODESIGN_ARGS[@]}" "$bin_file"
    SIGNED_COUNT=$((SIGNED_COUNT + 1))
  fi
done < <(find "$BUNDLED_PY_ROOT" -type f -print0)

echo "    Signed $SIGNED_COUNT Mach-O binaries inside Contents/Resources/Python"

codesign "${CODESIGN_ARGS[@]}" "$APP_DIR/Contents/MacOS/Chavanni"
codesign "${CODESIGN_ARGS[@]}" "$APP_DIR"

echo "==> Verifying code signature..."
codesign --verify --deep --strict --verbose=2 "$APP_DIR"

# 12. Create and sign DMG
DMG_NAME="Chavanni-${VERSION}-macos-arm64.dmg"
DMG_PATH="$OUTPUT_DIR/$DMG_NAME"
rm -f "$DMG_PATH"

DMG_STAGE="$STAGE_DIR/dmg"
mkdir -p "$DMG_STAGE"
cp -a "$APP_DIR" "$DMG_STAGE/Chavanni.app"
ln -s /Applications "$DMG_STAGE/Applications"

cat > "$DMG_STAGE/README.txt" <<'EOF'
Chavanni for macOS
==================

To install:
  Drag Chavanni.app into the Applications folder, then open Chavanni from
  Applications. Chavanni runs quietly in your menu bar and opens in your
  default web browser.

Your data stays on your Mac:
  Uninstalling Chavanni (dragging Chavanni.app to the Trash) leaves your
  portfolio database, backups, and settings untouched in:
    ~/.local/share/chavanni
    ~/.config/chavanni
EOF

echo "==> Creating DMG: $DMG_PATH"
hdiutil create \
  -volname "Chavanni $VERSION" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

if [[ "$ADHOC" -eq 0 ]]; then
  echo "==> Signing DMG..."
  codesign --force --timestamp --sign "$SIGN_IDENTITY" "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"
fi

# 13. Optional notarization & stapling
if [[ "$NOTARIZE" -eq 1 ]]; then
  echo "==> Submitting DMG for Apple notarization..."
  NOTARY_ARGS=()
  if [[ -n "${APPLE_NOTARY_KEY_PATH:-}" && -n "${APPLE_NOTARY_KEY_ID:-}" && -n "${APPLE_NOTARY_ISSUER_ID:-}" ]]; then
    NOTARY_ARGS+=(--key "$APPLE_NOTARY_KEY_PATH" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID")
  elif [[ -n "${NOTARYTOOL_PROFILE:-}" ]]; then
    NOTARY_ARGS+=(--keychain-profile "$NOTARYTOOL_PROFILE")
  elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
    NOTARY_ARGS+=(--apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD")
  else
    echo "Error: Set APPLE_NOTARY_KEY_PATH + APPLE_NOTARY_KEY_ID + APPLE_NOTARY_ISSUER_ID, NOTARYTOOL_PROFILE, or APPLE_ID + APPLE_TEAM_ID + APPLE_APP_SPECIFIC_PASSWORD for --notarize." >&2
    exit 1
  fi

  NOTARY_OUT="$(xcrun notarytool submit "$DMG_PATH" "${NOTARY_ARGS[@]}" --wait 2>&1)"
  echo "$NOTARY_OUT"
  if ! echo "$NOTARY_OUT" | grep -q "status: Accepted"; then
    echo "Error: Notarization was not accepted." >&2
    exit 1
  fi

  echo "==> Stapling notarization ticket to DMG..."
  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
fi

echo ""
echo "==> Done!"
echo "    App: $APP_DIR ($(du -sh "$APP_DIR" | awk '{print $1}'))"
echo "    DMG: $DMG_PATH ($(du -sh "$DMG_PATH" | awk '{print $1}'))"
