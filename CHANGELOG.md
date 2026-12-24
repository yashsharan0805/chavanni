# Changelog

Notable, user-readable changes for each Chavanni release, newest first. Each version's section is also used as the GitHub Release notes.

## [Unreleased]

### Added
- **Seven built-in themes**, each in light and dark: Passbook (the default), Graphite, Quartz, Glaze, Lime, Sodium and High contrast. Pick one from the **Theme** button or **Settings → Sync & Backups**. By [Vijay Singh](https://github.com/vijayksingh) (#248), with Graphite following a design by [ayush-that](https://github.com/ayush-that) (#205).
- **Encrypted second backup folder:** set a passphrase in **Settings → Sync & Backups** and copies in that folder become encrypted full backups that restore on a new computer with only the passphrase.
- **Original statements:** choose not to keep imported statement files, and delete the ones already saved.

### Changed
- Making and restoring encrypted full backups needs much less memory.

### Fixed
- A PAN column in a mapped CSV or Excel file is no longer suggested as the account number.
- **MF Monthly Holdings (Look-through)** reads a fund's newest list of holdings when the fund house has printed the fund's name differently over the years. Such a fund could keep a list that was months or years old, and **Data Health** said "Disclosure too old" after every sync. It also tells apart funds whose names differ only in a word such as Quarterly or Annual. By [Sharath Patali](https://github.com/patali) (#286).

## [0.5.0] - 2026-12-24

### Added
- **In-app backup restore and diagnostics** under **Settings → Sync & Backups**, with pre-restore safety snapshots and automatic pausing of webhooks, connected-app tokens, and user plugins on restore.
- **Broker recipes** (bundled and custom TOML mappings) with synthetic format contribution for community broker CSV/XLSX statements.
- **Built-in MFCentral Detailed CAS PDF parser** supporting Detailed CAS statements from 1 Jan 2023 onwards.
- **Inbox review queue** for reviewing, approving, rejecting, and undoing statement imports, corporate-action proposals, and **bulk transaction edits and deletions**.
- **NSE/BSE corporate-action data feeds** (under **Settings → Sync & Backups**) and the **built-in corporate-action proposer** (under **Settings → Extensions**). Both are on by default. Chavanni now downloads NSE's daily corporate-action file, and BSE's price file if you hold a share that only BSE lists. Proposals wait in Inbox for your approval.
- **Inbox alert rules and phone webhooks** with safe-egress HTTP validation (HTTPS/TLS checks and private/metadata address blocking).
- **Summary fixed-deposit balance snapshots** (`event_type=VALUATION`) and a bundled Chavanni CSV import template, by [Yash Sharan](https://github.com/yashsharan0805) (#230).
- **Connected apps REST API**, opt-in CAS auto-apply, and the `apps/imap-cas` email-to-Chavanni companion app. [Yash Sharan](https://github.com/yashsharan0805) made it queue statements whose email headers aren't fully signed for your review (#246).
- The official CDSL UDiFF CSV files, for transactions and for holdings, can be imported.
- **Pulley64 WASM plugin sandbox** under **Settings → Extensions**, with demo Asset Drift and Goal Projection plugins and `chavanni ext` CLI tooling.

### Changed
- **AI apps that run `chavanni mcp` on your computer can now submit statements and propose changes.** Before, they could only read. Everything waits in Inbox for your approval. Add `--read-only` to the command to keep it as it was.
- The first start upgrades the database from version 2 to 8 and saves a copy first. Chavanni 0.4.0 can't open an upgraded database, so you need that copy to go back.
- Quit an older Chavanni before you open the new version.
- `chavanni mcp-token create` makes tokens that work for 365 days unless you say otherwise. It was 90.
- **Settings → MCP & AI Agents** is now **Connected apps & AI**.
- If you use `deploy/Caddyfile`, copy the new one. The old one refuses encrypted backups over 54 MB when you restore them in the app.

### Fixed
- Prices of shares and ETFs from Yahoo Finance load again. Without them, TWR and the performance chart could be wrong and still say "Exact". TWR now says "Estimated" when older prices are missing.
- On Ubuntu, the desktop app signs you in with the Firefox that comes with it, and with other browsers installed as snaps.
- A connected-app token limited to some PANs no longer sees, in the job status, which shares the other PANs hold.
- The AI app configuration that you copy from Settings works in the desktop apps and in Docker.
- An import preview keeps the PAN that you chose, and offers a new preview when it is out of date.
- The form for editing a transaction shows the right fields for each type of transaction.
- Pages no longer show old figures after an import or an edit.
- Statement previews no longer say a balance "removes" units when it is already counted.
- A share first seen in the NSE price list takes its full name from the next statement or CSV that gives one.
- **Reconcile** points out a broker marked as settling outside Chavanni whose units the person's only demat statement may already include.
- A CSV whose damaged quotation marks join the last heading to the next row is refused instead of losing that row.
- Credits between a person's own demats: "Skip" is no longer suggested after an earlier debit with contradictory words, and the question says when **Add** keeps the recorded cost.
- Large broker tradebooks preview much faster: a 100,000-row file takes less than half the time.
- A purchase that was only partly settled on one demat statement is no longer counted twice after several bonuses and splits with rounded-down shares, after a merger, or when some shares were sold before the next statement. Sales, purchase dates and bonus shares are worked out from the shares really held.
- A trade in a file with a share's old ISIN is no longer recorded under the new ISIN when both have the same ticker. The units and value were wrong after a split. Undo and import such a file again to correct it.
- **Overview → Recent activity** shows `—` instead of made-up units for dividends, SGB interest and EPF, PPF and fixed-deposit entries.
- Editing a transaction whose cost and purchase date are known no longer says the amount will not be marked as known, and the sidebar no longer shows a fixed "Saved here · 20 Dec" date.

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
