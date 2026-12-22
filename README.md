# Chavanni

**Chavanni** is a local-first portfolio and Indian tax workbench for a multi-PAN household — stocks, mutual funds, SGBs, EPF/PPF and NPS, with no paid APIs and your ledger kept on your own machine.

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
- **Statement imports** — password-protected CAMS/KFintech and NSDL/CDSL CAS PDFs, Zerodha tradebooks, CDSL Easi DPC9/UDiFF and Chavanni CSV, with preview, duplicate/conflict handling and reconciliation.
- **Portfolio analytics** — TWR vs Nifty 50 (percentage points), XIRR, look-through company exposure, fund overlap, fee drag, Data Health and margin notes.
- **Tax & income** — Schedule 112A, realized gains, harvesting, dividends/interest and a downloadable tax pack; estimates are clearly marked and are not tax advice.
- **Private by default** — passkey sign-in, masked PANs and amounts, encrypted secrets, encrypted full backups, and read-only CLI/MCP access.

## Quickstart

Passkeys need `localhost` or a domain name (never an IP address).

**Option 1 — Direct (`uv` + `pnpm`, Linux):**

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
uv sync --python 3.12
pnpm --dir frontend install --frozen-lockfile && pnpm --dir frontend build
uv run chavanni migrate
uv run chavanni auth bootstrap
CHAVANNI_COOKIE_SECURE=0 uv run chavanni web --host 127.0.0.1 --port 8765
```

Open `http://localhost:8765` and paste the bootstrap token to create your first passkey.

**Option 2 — Docker Compose (web + scheduler):**

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
mkdir -p ~/.local/share/chavanni ~/.config/chavanni
cp .env.example .env
# Edit .env: set CHAVANNI_HOSTNAME, CHAVANNI_RP_ID and CHAVANNI_ORIGIN to your HTTPS domain.
docker compose up -d --build
docker compose exec web chavanni auth bootstrap
```

Open your configured domain and paste the bootstrap token. Prebuilt multi-arch images are published to the public GitHub Container Registry package `ghcr.io/shantanugoel/chavanni` on each release (for example `:0.3.4`, `:0.3` and `:latest`); set `CHAVANNI_IMAGE=ghcr.io/shantanugoel/chavanni:0.3.4` and run `docker compose up -d --no-build` to use one. For a local plain-HTTP trial without Caddy, see [Getting Started](docs/getting-started.md).

## Documentation

- [Documentation index](docs/README.md) — getting started, user guide, backups, security, CLI/MCP and FAQ.
- [Changelog](CHANGELOG.md)
- [Architecture](docs/architecture.md) · [Tax rules](docs/tax-rules.md) · [Tax examples](docs/tax-examples.md) · [Design language](docs/design-language.md) · [NPS](docs/nps.md) · [AMFI fund class decisions](docs/amfi-fund-class-decisions.md)
- [GitHub Issues](https://github.com/shantanugoel/chavanni/issues)

## License

MIT — see [LICENSE](LICENSE).
