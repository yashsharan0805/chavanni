# Getting started

Chavanni runs on Linux. Pick a direct install (`uv` + `pnpm`) or Docker Compose (`web` + `scheduler`). No paid APIs or external accounts are needed.

## Requirements

- `git`
- Direct install: [`uv`](https://docs.astral.sh/uv/) (Python 3.12 is provisioned automatically), Node.js 24+, and [`pnpm`](https://pnpm.io/installation)
- Docker install: Docker Engine with Compose v2, plus Caddy or another TLS reverse proxy for network access

## Direct install

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
uv sync --python 3.12
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
uv run chavanni migrate
uv run chavanni auth bootstrap   # 15-minute, single-use registration token
CHAVANNI_COOKIE_SECURE=0 uv run chavanni web --host 127.0.0.1 --port 8765
```

Open `http://localhost:8765` — use `localhost`, not an IP address; WebAuthn rejects IP addresses as relying parties. Paste the bootstrap token, create a passkey, and save the recovery key shown once.

Stop with Ctrl+C. Start later with the same `chavanni web` command. You only need a new bootstrap token if the previous one expired. Change `--port` if 8765 is busy.

`CHAVANNI_COOKIE_SECURE=0` is only for local plain HTTP. Leave the default Secure cookie for HTTPS deployments.

Data defaults to `~/.local/share/chavanni` (`CHAVANNI_DATA_DIR`) and config to `~/.config/chavanni` (`CHAVANNI_CONFIG_DIR`). Set both before every command if you move them.

To seed a made-up portfolio from the CLI:

```bash
uv run chavanni seed-demo
```

This writes into your **real** ledger. Prefer **Explore with sample data** on the first screen unless the data folder is disposable.

## Docker Compose

```bash
git clone https://github.com/shantanugoel/chavanni.git
cd chavanni
mkdir -p ~/.local/share/chavanni ~/.config/chavanni
cp .env.example .env
# Set CHAVANNI_HOSTNAME, CHAVANNI_RP_ID and CHAVANNI_ORIGIN to your HTTPS domain.
docker compose up -d --build
docker compose exec web chavanni auth bootstrap
```

Open your configured domain and paste the token. The `web` and `scheduler` services share the same image and host bind mounts; start only the web app with `docker compose up -d web`.

Releases publish multi-arch images (`linux/amd64`, `linux/arm64`) at `ghcr.io/shantanugoel/chavanni`, tagged with version, major/minor, and `latest`:

```bash
docker pull ghcr.io/shantanugoel/chavanni:0.3.4
# Set CHAVANNI_IMAGE=ghcr.io/shantanugoel/chavanni:0.3.4 in .env
docker compose up -d --no-build
docker compose exec web chavanni auth bootstrap
```

### Local HTTP trial

For a local plain-HTTP trial without Caddy, set:

```bash
CHAVANNI_HOSTNAME=localhost
CHAVANNI_RP_ID=localhost
CHAVANNI_ORIGIN=http://localhost:8765
CHAVANNI_COOKIE_SECURE=0
```

Then run `docker compose up -d --build` and open `http://localhost:8765`.

### Host UID/GID

Compose reads `.env` as plain values. If your host user is not UID/GID 1000, add your IDs so bind mounts are writable:

```bash
echo "CHAVANNI_UID=$(id -u)" >> .env
echo "CHAVANNI_GID=$(id -g)" >> .env
```

For rootless Docker or Podman, use `CHAVANNI_UID=0` and `CHAVANNI_GID=0`.

## First run and sample data

An empty installation starts with two choices:

- **Import statements** — recommended for your own portfolio. Use a **detailed** CAMS/KFintech CAS with folio dates and transactions; a summary CAS lacks dates and prices.
- **Explore with sample data** — opens a made-up household portfolio with a permanent **Sample data** banner and a one-click **Leave** button.

Sample data lives under `<data_dir>/sample/` with its own database, imports, backups, locks, and master key. Leaving deletes only that folder. While sample mode is active, writes, jobs, backups, and exports stay in the sample folder and feeds do not run.

CLI and MCP default to real data and print the data source; pass `--sample` to use sample data. Auth and MCP tokens always belong to the real installation.

## HTTPS, hostname and passkeys

Passkeys bind to a site address, and WebAuthn requires `localhost` or a domain name — never an IP.

1. Give the host a permanent DNS name (for example `chavanni.home.example.com`) reachable from your browser.
2. Configure the address:
   - `CHAVANNI_HOSTNAME` — hostname, e.g. `chavanni.home.example.com`
   - `CHAVANNI_RP_ID` — same bare hostname, no scheme or port
   - `CHAVANNI_ORIGIN` — `https://` plus the hostname
   - `CHAVANNI_COOKIE_SECURE=1` — default Secure `__Host-` cookie
3. Terminate HTTPS on port 443 and forward to `127.0.0.1:8765`. `deploy/Caddyfile` is a Caddy example using Cloudflare DNS-01 so TLS is issued without proxying LAN traffic through the cloud. It needs a Caddy build with the Cloudflare DNS module and a `CLOUDFLARE_API_TOKEN` with DNS edit rights.
4. Open the HTTPS URL, register a passkey with the bootstrap token, and save the recovery key.
5. After a hostname change or restore at a different address, sign in with the recovery key under **Settings → Security & Secrets**, or run `chavanni auth create-session` from a host shell and register a new passkey.

Never expose plain HTTP on a network without a TLS proxy.

## Native systemd

`deploy/` also provides `deploy/Caddyfile` and systemd user units for `chavanni-web.service` and `chavanni-scheduler.service`.

```bash
mkdir -p ~/.local/bin ~/.config/systemd/user
ln -sf "$PWD/.venv/bin/chavanni" ~/.local/bin/chavanni
cp deploy/systemd/chavanni-web.service deploy/systemd/chavanni-scheduler.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now chavanni-web.service chavanni-scheduler.service
loginctl enable-linger "$USER"   # keep running while logged out
```

Both units read optional `KEY=value` lines from `~/.config/chavanni/chavanni.env`. Job times come from **Settings → Sync & Backups** and need no restart. To use another `chavanni` binary, override `ExecStart` with `systemctl --user edit <unit>`.

Earlier releases shipped separate `chavanni-{sync-nav,sync-bhavcopy,sync-mf-portfolios,backup}.{service,timer}` units. They ignore Settings and would double-run jobs. Remove them before using the scheduler:

```bash
systemctl --user disable --now chavanni-sync-nav.timer chavanni-sync-bhavcopy.timer \
  chavanni-sync-mf-portfolios.timer chavanni-backup.timer
rm -f ~/.config/systemd/user/chavanni-{sync-nav,sync-bhavcopy,sync-mf-portfolios,backup}.{service,timer}
systemctl --user daemon-reload
```

## Upgrading

Only `chavanni migrate` and long-running services (`web`, `scheduler`, `mcp`, `mcp --http`) may upgrade the schema. Other commands refuse an out-of-date database and leave it untouched.

- **Direct:** stop services, `git pull --ff-only`, `uv sync --python 3.12`, rebuild the frontend (`pnpm --dir frontend install --frozen-lockfile && pnpm --dir frontend build`), then start again. Services back up and migrate on start; or run `uv run chavanni migrate` first.
- **Docker:** `git pull --ff-only` (or pull a new image), then `docker compose up -d --build` (or `up -d`). Services upgrade on start after backing up. Explicit upgrade: `docker compose run --rm web chavanni migrate --yes`.
- **systemd:** pull and rebuild as for a direct install, then `systemctl --user restart chavanni-web chavanni-scheduler`.
- **CLI/scripts:** `uv run chavanni migrate` confirms before upgrading an older database and prints the schema versions and pre-migration backup folder. Non-interactive runs need `--yes`.

Migrations write a checked copy under `backups/pre-migration/` and roll back completely on failure. Your data, statements, settings, and passkeys survive upgrades. See [Operations](operations.md#backups-and-restore).
