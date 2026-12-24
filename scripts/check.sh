#!/usr/bin/env bash
# Every check, or one part of it. CI runs the parts side by side.
# Usage: scripts/check.sh [all|static|python|browser|docs]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

check_privacy() {
  echo "==> Scanning tracked files for PANs, home-folder paths and private hostnames..."
  uv run python scripts/check_private_data.py
}

check_openapi() {
  echo "==> Checking OpenAPI TypeScript schema drift..."
  TMP_OPENAPI="$(mktemp)"
  TMP_TYPES="$(mktemp)"
  trap 'rm -f "$TMP_OPENAPI" "$TMP_TYPES"' EXIT

  uv run chavanni export-openapi --output "$TMP_OPENAPI"
  ./frontend/node_modules/.bin/openapi-typescript "$TMP_OPENAPI" -o "$TMP_TYPES"

  if [ ! -f frontend/src/api/schema.d.ts ]; then
    echo "ERROR: frontend/src/api/schema.d.ts missing"
    exit 1
  fi

  if ! diff -u frontend/src/api/schema.d.ts "$TMP_TYPES"; then
    echo "ERROR: OpenAPI TypeScript types drifted. Run:"
    echo "  uv run chavanni export-openapi --output /tmp/openapi.json && pnpm --dir frontend exec openapi-typescript /tmp/openapi.json -o frontend/src/api/schema.d.ts"
    exit 1
  fi
}

build_frontend() {
  echo "==> Building the frontend..."
  pnpm --dir frontend build
}

check_static() {
  echo "==> Running ruff lint..."
  uv run ruff check src tests apps/imap-cas

  check_privacy

  echo "==> Running apps/imap-cas tests..."
  uv --directory apps/imap-cas run --extra dev pytest -q

  check_openapi

  echo "==> Running frontend typecheck and component tests..."
  pnpm --dir frontend typecheck
  pnpm --dir frontend test
  build_frontend

  echo "==> Checking first-page JavaScript size..."
  node scripts/check_frontend_size.mjs
}

check_python() {
  echo "==> Running pytest..."
  ./scripts/pytest.sh
}

# Needs a built frontend.
check_browser() {
  echo "==> Running browser tests..."
  pnpm --dir frontend exec playwright test
}

# What a docs change can break: the privacy scan, and the tax tests that read docs/tax-rules.md.
check_docs() {
  check_privacy
  echo "==> Running the tax tests..."
  # Not the speed tests: a docs change can't slow the code, and beside other tests they time out.
  uv run pytest -n auto --dist loadfile -m "not speed" tests/tax
}

PART="${1:-all}"
case "$PART" in
  all) check_static; check_python; check_browser ;;
  static) check_static ;;
  python) check_python ;;
  browser) build_frontend; check_browser ;;
  docs) check_docs ;;
  *)
    echo "Usage: scripts/check.sh [all|static|python|browser|docs]" >&2
    exit 2
    ;;
esac

echo "==> All checks passed!"
