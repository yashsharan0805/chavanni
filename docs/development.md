# Development & verification

Run the full check suite — ruff lint, privacy scan of tracked files, pytest suite, OpenAPI TypeScript schema drift check, TypeScript typecheck, Vitest component tests, Vite production build, first-page JavaScript size check, and Playwright browser tests:

```bash
./scripts/check.sh
```

## Frontend commands

```bash
pnpm --dir frontend test               # Vitest component and helper tests
pnpm --dir frontend test:e2e           # build, then Playwright browser tests
pnpm --dir frontend test:e2e:install   # install Chromium into the Playwright cache if missing
pnpm --dir frontend build && node scripts/check_frontend_size.mjs  # first-page size check (limit 250 KB)
```

Browser tests start their own servers on free ports and use temporary databases under temporary `CHAVANNI_DATA_DIR`, `CHAVANNI_CONFIG_DIR`, `HOME`, and XDG folders. Coverage includes:

- Shared servers for an empty database, one PAN, two PANs, and the journey dataset; every page is checked in each.
- Sample mode opened in two tabs, checked for no outside requests, and left in one click.
- Phone layout at 360, 390, 768, and 1280 px for sideways scrolling or protruding elements.
- Axe (`@axe-core/playwright`, development dependency only) on every page and tab in light and dark themes, plus open panels, dialogs, menus, popups, and forms, failing on serious or critical findings.
- Keyboard-only statement import, phone holding cards, focus handling, command palette, and pop-up notes.
- Child Python processes block and record outside network calls; tests never touch your real data folder or call AMFI, NSE, or Yahoo.

The size check counts both first-page route chunks (`AuthScreen` and `OverviewPage`) and their static imports/preloads, not dynamically loaded pages or ECharts.

## Test policy

Tests assert behaviour, data, privacy, and accessibility contracts. Do not pin prose, docs wording, comments, source strings, or CSS class names unless that wording or format is the product (for example the tax disclaimer, privacy masks, or export/status codes). Locate UI through roles, labels, URLs, and stable `data-testid` hooks rather than copy.

## Privacy scan

`scripts/check_private_data.py` fails if any git-tracked file contains:

- PAN-shaped text in any case, including glued to other letters/digits, other than allow-listed made-up sample PANs
- a home-folder path (`/home/<user>/`, `/Users/<user>/`)
- a private hostname or address (`.lan`, `.local`, `.internal`, `.home.arpa`, `.ts.net`, RFC 1918, and Tailscale IPs)

Findings are printed masked. Sample PANs, public hosts, and skipped files go in `scripts/privacy-allowlist.txt`; a line can carry `privacy-scan: allow`. A personal domain the scan cannot recognise can be listed as a regular expression in the untracked file `.git/info/private-patterns`. Binary files (a NUL byte in the first 8 KB: PDF, XLSX, images, UTF-16 text) are skipped, so do not rely on this to protect committed statements.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `scripts/check.sh` on every pull request and push to `main`, installing Python 3.12 with `uv sync --locked` and frontend dependencies with `pnpm install --frozen-lockfile`, caching Playwright, and running pytest separately with `TZ=Asia/Kolkata` (the main run uses `TZ=UTC`). `scripts/pytest.sh` runs the suite in parallel and then tests marked `speed` alone, because alongside other tests they measure machine load rather than the code.

## Releases

Releases are created by pushing a version tag; nothing is published from a branch. Update `CHANGELOG.md` with a concise release section for the version (crediting external PR contributors by name/handle on the changes they contributed, since that section is used as the GitHub Release notes), keep the version in sync in `pyproject.toml`, `uv.lock`, `src/chavanni/__init__.py`, and `frontend/package.json`, commit to `main` after CI passes, then push the tag:

```bash
git tag -a v0.4.0 -m "Chavanni 0.4.0"
git push origin v0.4.0
```

Pushing a `vMAJOR.MINOR.PATCH` tag runs `.github/workflows/release.yml`, which:

1. Refuses unless the tag matches all version declarations and `CHANGELOG.md` has a bulleted section for that version.
2. Runs the full `CI` workflow (`.github/workflows/ci.yml`) on the tagged commit in parallel with desktop builds, gating GHCR image publishing and the final GitHub Release on CI passing.
3. Builds and pushes a multi-arch (`linux/amd64`, `linux/arm64`) image to `ghcr.io/shantanugoel/chavanni`, tagged with version, `MAJOR.MINOR`, and `latest` (prerelease tags skip `latest`), and verifies anonymous pullability.
4. Builds, signs/notarizes, and smoke-tests the macOS arm64 DMG (`Chavanni-<version>-macos-arm64.dmg`) and builds/smoke-tests the Linux x86_64 `.deb` and `.tar.gz` packages.
5. Creates the GitHub Release with that version's changelog highlights, container pull command, desktop artifacts, and `SHA256SUMS.txt`.

A failed verification, CI, image, or desktop packaging job stops the release before the GitHub Release is created.

### Desktop packaging

Packaging scripts build self-contained desktop bundles with a standalone `uv`-managed Python 3.12 runtime and the compiled frontend:

- **macOS (arm64):** `desktop/macos/build_macos.sh` builds `dist/macos/Chavanni.app` and `dist/macos/Chavanni-<version>-macos-arm64.dmg`. Pass `--adhoc` for local unsigned testing, or `--sign-identity "<identity>" --notarize` for Developer ID signing and Apple notarization.
- **Linux (x86_64):** `desktop/linux/build_linux.sh` builds `dist/linux/Chavanni-<version>-linux-x86_64.tar.gz` and `dist/linux/Chavanni-<version>-linux-x86_64.deb` (pass `--tar-only` to skip `.deb`).

Signed and notarized macOS releases in `.github/workflows/release.yml` require these GitHub Actions repository secrets:

- `MACOS_CERTIFICATE_P12_BASE64` — base64-encoded Developer ID Application `.p12` certificate
- `MACOS_CERTIFICATE_PASSWORD` — password for the `.p12` certificate
- `MACOS_CODESIGN_IDENTITY` — signing identity string (e.g., `Developer ID Application: ...`)
- `APPLE_NOTARY_KEY_BASE64` — base64-encoded App Store Connect API `.p8` private key
- `APPLE_NOTARY_KEY_ID` — App Store Connect API Key ID
- `APPLE_NOTARY_ISSUER_ID` — App Store Connect API Issuer ID (UUID)
