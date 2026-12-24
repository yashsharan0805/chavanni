# Chavanni

**Chavanni** is a local-first portfolio and Indian tax workbench for a multi-PAN household — stocks, mutual funds, SGBs, EPF/PPF and NPS, with no paid APIs and your ledger kept on your own machine.

## Table of contents

- [Showcase](#showcase)
- [Features](#features)
- [Quickstart](#quickstart)
- [Documentation](#documentation)
  - [Make Chavanni your own](#make-chavanni-your-own)
- [License](#license)

## Showcase

![Chavanni demo walkthrough](docs/assets/demo.gif)

| Overview | Holdings & Lot Detail |
| --- | --- |
| ![Overview](docs/assets/overview.png) | ![Holdings](docs/assets/holdings.png) |

| Overlap & Look-Through | Tax & Schedule 112A (Dark Theme) |
| --- | --- |
| ![Overlap and Risk](docs/assets/overlap.png) | ![Tax and Schedule 112A](docs/assets/tax-dark.png) |

## Features

- **Multi-PAN family ledger** — family or per-PAN scope, immutable append-only SQLite WAL history, manual entries and undoable imports.
- **Statement imports** — password-protected CAMS/KFintech/MFCentral (Detailed CAS from 1 Jan 2023+) and NSDL/CDSL CAS PDFs, Zerodha tradebooks, CDSL Easi DPC9/UDiFF and Chavanni CSV, with preview, duplicate/conflict handling and reconciliation.
- **Portfolio analytics** — TWR vs Nifty 50 (percentage points), XIRR, look-through company exposure, fund overlap, fee drag, Data Health and margin notes.
- **Tax & income** — Schedule 112A, realized gains, harvesting, dividends/interest and a downloadable tax pack; estimates are clearly marked and are not tax advice.
- **Private by default** — passkey sign-in, masked PANs and amounts, encrypted secrets, encrypted full backups, and connected apps whose changes wait for your approval.

## Quickstart

**Option 1 — Desktop app (macOS Apple silicon & Linux x86_64):**

Download the latest signed macOS DMG (`Chavanni-<version>-macos-arm64.dmg`) or Linux package (`.deb` / portable `.tar.gz`) from [GitHub Releases](https://github.com/shantanugoel/chavanni/releases) — no Python, Node, or terminal setup needed. Open **Chavanni** to launch your browser already signed in with a menu bar / system tray icon; see [Getting Started](docs/getting-started.md#desktop-app-mac--linux) for details.

**Option 2 — Direct source install (`uv` + `pnpm`, macOS & Linux):**

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
uv sync --python 3.12
pnpm --dir frontend install --frozen-lockfile && pnpm --dir frontend build
uv run chavanni start
```

`chavanni start` initializes or upgrades the database, runs the web app and scheduler together, and opens `http://chavanni.localhost:8765` already signed in (passkeys are optional in Settings). For headless servers, use `uv run chavanni web` with `chavanni auth bootstrap` (passkeys require `localhost` or a domain name, never an IP address) — see [Getting Started](docs/getting-started.md).

**Option 3 — Docker Compose (web + scheduler):**

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
mkdir -p ~/.local/share/chavanni ~/.config/chavanni
cp .env.example .env
# Edit .env: set CHAVANNI_HOSTNAME, CHAVANNI_RP_ID and CHAVANNI_ORIGIN to your HTTPS domain.
docker compose up -d --build
docker compose exec web chavanni auth bootstrap
```

Open your configured domain and paste the bootstrap token. Prebuilt multi-arch images are published to the public GitHub Container Registry package `ghcr.io/shantanugoel/chavanni` on each release (for example `:0.5.0`, `:0.5` and `:latest`); set `CHAVANNI_IMAGE=ghcr.io/shantanugoel/chavanni:0.5.0` and run `docker compose up -d --no-build` to use one. For a local plain-HTTP trial without Caddy, see [Getting Started](docs/getting-started.md).

## Documentation

- [Documentation index](docs/README.md) — getting started, user guide, backups, security, CLI/MCP and FAQ.
- [Contributing](CONTRIBUTING.md) — report bugs, propose changes, open pull requests
- [Changelog](CHANGELOG.md)
- [Architecture](docs/architecture.md) · [Tax rules](docs/tax-rules.md) · [Tax examples](docs/tax-examples.md) · [Design language](docs/design-language.md) · [NPS](docs/nps.md) · [AMFI fund class decisions](docs/amfi-fund-class-decisions.md)
- [GitHub Issues](https://github.com/shantanugoel/chavanni/issues)

### Make Chavanni your own

- [Extending overview](docs/extending/README.md) — Choose the right extension method for your job.
- [CLI & MCP](docs/cli-and-mcp.md) — Run jobs, manage tokens, and connect agents.
- [Connected apps](docs/extending/connected-apps.md) — Call Chavanni's REST/MCP APIs with scoped tokens.
- [Built-in extensions](docs/extending/built-ins.md) — Switch or replace shipped parsers and proposers.
- [WASM plugins](docs/extending/wasm-plugins.md) — Build sandboxed cards, alerts, and proposals.
- [Broker recipes](docs/extending/recipes.md) — Map broker CSV and Excel export columns.
- [Alert rules & webhooks](docs/extending/alerts-and-webhooks.md) — Tune Inbox alerts and phone notifications.

## License

MIT — see [LICENSE](LICENSE).
