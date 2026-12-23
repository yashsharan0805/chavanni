#!/usr/bin/env bash
set -euo pipefail

# Generate macOS (.icns + menu bar template PNGs) and/or Linux (hicolor PNGs) icons
# from desktop/assets/chavanni-icon.svg and desktop/assets/chavanni-tray-template.svg.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ASSETS_DIR="$REPO_ROOT/desktop/assets"
APP_SVG="$ASSETS_DIR/chavanni-icon.svg"
TRAY_SVG="$ASSETS_DIR/chavanni-tray-template.svg"

OUT_DIR="$REPO_ROOT/desktop/assets/generated"
BUILD_MACOS=0
BUILD_LINUX=0

if [[ "$(uname -s)" == "Darwin" ]]; then
  BUILD_MACOS=1
else
  BUILD_LINUX=1
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir)
      OUT_DIR="$2"
      shift 2
      ;;
    --linux)
      BUILD_LINUX=1
      shift
      ;;
    --linux-only)
      BUILD_MACOS=0
      BUILD_LINUX=1
      shift
      ;;
    --macos)
      BUILD_MACOS=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: generate_icons.sh [--out-dir DIR] [--macos] [--linux] [--linux-only]
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Render an SVG to a square PNG of the requested pixel size, preserving transparency.
# Optional 4th arg: "template" for monochrome black-on-transparent tray icons.
render_svg() {
  local svg_path="$1"
  local size="$2"
  local out_png="$3"
  local mode="${4:-color}"

  if command -v rsvg-convert >/dev/null 2>&1; then
    rsvg-convert -w "$size" -h "$size" "$svg_path" -o "$out_png"
    return 0
  fi

  if command -v qlmanage >/dev/null 2>&1; then
    local base
    base="$(basename "$svg_path")"
    local ql_size="$size"
    if [[ "$ql_size" -lt 512 ]]; then
      ql_size=512
    fi
    local ql_dir="$TMP_DIR/ql_${base}_${ql_size}"
    mkdir -p "$ql_dir"
    local ql_png="$ql_dir/${base}.png"
    if [[ ! -f "$ql_png" ]]; then
      qlmanage -t -s "$ql_size" -o "$ql_dir" "$svg_path" >/dev/null 2>&1
    fi
    if [[ ! -f "$ql_png" ]]; then
      echo "Error: qlmanage failed to render $svg_path" >&2
      exit 1
    fi
    if command -v magick >/dev/null 2>&1; then
      if [[ "$mode" == "template" ]]; then
        # qlmanage renders on opaque white; convert dark strokes to pure black with anti-aliased alpha.
        magick "$ql_png" -alpha off -colorspace Gray -negate -background black -alpha shape \
          -resize "${size}x${size}" PNG32:"$out_png"
      else
        # Flood-fill the exterior white canvas from all four corners to restore transparent rounded corners.
        local max_idx=$((ql_size - 1))
        magick "$ql_png" -alpha set -fuzz 2% -fill none \
          -draw "color 0,0 floodfill" \
          -draw "color ${max_idx},0 floodfill" \
          -draw "color 0,${max_idx} floodfill" \
          -draw "color ${max_idx},${max_idx} floodfill" \
          -resize "${size}x${size}" PNG32:"$out_png"
      fi
    elif command -v sips >/dev/null 2>&1; then
      sips -z "$size" "$size" "$ql_png" --out "$out_png" >/dev/null
    else
      echo "Error: neither magick nor sips found to resize rendered PNG" >&2
      exit 1
    fi
    return 0
  fi

  if command -v magick >/dev/null 2>&1; then
    magick -background none -density 300 "$svg_path" -resize "${size}x${size}" PNG32:"$out_png"
    return 0
  fi

  echo "Error: no SVG renderer found (install rsvg-convert, ImageMagick, or run on macOS)" >&2
  exit 1
}

if [[ "$BUILD_MACOS" -eq 1 ]]; then
  if ! command -v iconutil >/dev/null 2>&1; then
    echo "Error: iconutil is required to build Chavanni.icns on macOS" >&2
    exit 1
  fi

  MASTER_1024="$TMP_DIR/app_1024.png"
  render_svg "$APP_SVG" 1024 "$MASTER_1024"

  ICONSET="$TMP_DIR/Chavanni.iconset"
  mkdir -p "$ICONSET"

  resize_from_master() {
    local px="$1"
    local dest="$2"
    if command -v magick >/dev/null 2>&1; then
      magick "$MASTER_1024" -resize "${px}x${px}" "$dest"
    else
      sips -z "$px" "$px" "$MASTER_1024" --out "$dest" >/dev/null
    fi
  }

  resize_from_master 16   "$ICONSET/icon_16x16.png"
  resize_from_master 32   "$ICONSET/icon_16x16@2x.png"
  resize_from_master 32   "$ICONSET/icon_32x32.png"
  resize_from_master 64   "$ICONSET/icon_32x32@2x.png"
  resize_from_master 128  "$ICONSET/icon_128x128.png"
  resize_from_master 256  "$ICONSET/icon_128x128@2x.png"
  resize_from_master 256  "$ICONSET/icon_256x256.png"
  resize_from_master 512  "$ICONSET/icon_256x256@2x.png"
  resize_from_master 512  "$ICONSET/icon_512x512.png"
  cp "$MASTER_1024"       "$ICONSET/icon_512x512@2x.png"

  iconutil -c icns "$ICONSET" -o "$OUT_DIR/Chavanni.icns"

  # macOS template menu bar icons (18pt @1x and @2x)
  render_svg "$TRAY_SVG" 18 "$OUT_DIR/ChavanniTrayTemplate.png" template
  render_svg "$TRAY_SVG" 36 "$OUT_DIR/ChavanniTrayTemplate@2x.png" template
  echo "Generated macOS icons in $OUT_DIR"
fi

if [[ "$BUILD_LINUX" -eq 1 ]]; then
  for sz in 16 32 48 128 256 512; do
    dest_dir="$OUT_DIR/hicolor/${sz}x${sz}/apps"
    mkdir -p "$dest_dir"
    render_svg "$APP_SVG" "$sz" "$dest_dir/chavanni.png"
  done
  render_svg "$TRAY_SVG" 22 "$OUT_DIR/chavanni-tray-22.png" template
  render_svg "$TRAY_SVG" 44 "$OUT_DIR/chavanni-tray-44.png" template
  echo "Generated Linux icons in $OUT_DIR"
fi
