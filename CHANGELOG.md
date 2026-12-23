# Changelog

Notable, user-readable changes for each Chavanni release, newest first. Each version's section is also used as the GitHub Release notes.

## [0.4.0] - 2026-12-22

### Added
- Native desktop apps for macOS (Apple Silicon menu-bar launcher distributed as a signed, notarized `.dmg`) and Linux (`x86_64` GTK3/AppIndicator tray launcher distributed as `.deb` and `.tar.gz`), with bundled backend runtime, automatic pre-upgrade backups, update checks, and first-run onboarding.
- `chavanni start` CLI command for single-command local startup with dual-stack loopback binding, automatic browser handoff, RP-scoped passkeys, and streamlined local auth/settings UX.

## [0.3.4] - 2026-12-22

### Added
- Track cumulative fixed deposits by FD account or receipt reference, with optional annual interest rate and maturity date, editable FD details, and CSV import via `fd_reference`; FD ledger events display as cash amounts.
- Settings now expose all staleness thresholds, including Chavanni CSV and MF portfolio disclosures, with `config.toml` defaults honored and Data Health using the configured MF portfolio limit.

### Changed
- Rewrote the documentation for concision and accuracy.

### Fixed
- Raise the historical mutual-fund archive decompression limit to 4 GiB.
- Show clearer PDF import errors and MFCentral guidance: MFCentral CAS PDFs are not supported yet, so request Detailed CAS PDFs from CAMS or KFintech.

## [0.3.3] - 2026-12-21

### Changed
- Redesigned the manual transaction form so asset kind and event type come first, catalog search appears only for market assets, and the fields shown match the selected asset and event.
- Switching portfolio scope keeps the current page and state, caches each scope and prefetches sibling scopes in the background.
- Cached report/lot computations and faster Holdings/Quality loads keep pages responsive, and open tabs revalidate when the server ledger changes.

### Fixed
- Docker builds now install `git`, fixing dependency installation for the pinned `casparser` package.

## [0.3.2] - 2026-12-21

### Fixed
- Import demat CAS statements with the latest `casparser` fixes pinned from upstream: NSDL e-CAS statements no longer lose all demat accounts (and therefore equity holdings) to shifted duplicate text or drop Sovereign Gold Bond holdings.
- Refuse unreadable demat CAS statements with no accounts instead of accepting an empty import, and give NPS-only statements a specific explanation; warn when a CDSL account reports a balance but no holdings rows were read.
- Keep demat ETF and fund-of-funds classifications accurate through import and ledger reload, including truncated depository scheme names.
- On a fresh instance, use the PAN detected in a statement rather than showing a manual PAN field for every account, and when several accounts need a PAN show one shared field that can apply to all of them.

## [0.3.1] - 2026-12-21

### Fixed
- Signed-in API requests no longer return `401` when the browser has an unrelated `localhost` cookie containing JSON, such as Google's `g_state` cookie.
