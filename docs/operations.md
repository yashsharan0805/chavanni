# Operations, backups & security

## Data folders and permissions

| Path | Contents |
| --- | --- |
| `~/.local/share/chavanni/` (`CHAVANNI_DATA_DIR`) | `chavanni.db` + SQLite WAL sidecars, `imports/`, `backups/`, `locks/`, `logs/` (including `desktop.log` for the desktop app), `sample/`, `active-mode` |
| `~/.config/chavanni/` (`CHAVANNI_CONFIG_DIR`) | `config.toml`, `master.key`, `installation_id`, optional `chavanni.env` for systemd |

Folders are created `0700` and files `0600`. Every CLI command sets a `077` umask, and startup removes group/other permissions from Chavanni-owned files under the database, config, `imports/`, `backups/`, and `locks/` without changing the owner's permissions or touching unrelated files. Files owned by another user are reported, not modified. An empty or whitespace-only `CHAVANNI_DATA_DIR` or `CHAVANNI_CONFIG_DIR` is refused instead of silently using defaults.

## Configuration (`config.toml`)

`~/.config/chavanni/config.toml` is optional. `CHAVANNI_HOSTNAME`, `CHAVANNI_RP_ID` and `CHAVANNI_COOKIE_SECURE` override the matching `[web]` values; `CHAVANNI_ORIGIN` adds one more allowed origin to the list. Staleness thresholds saved in **Settings → Sync & Backups** override `config.toml`; when no Settings value is saved, `config.toml` overrides the built-in defaults.

```toml
[web]
hostname = "localhost"          # CHAVANNI_HOSTNAME
rp_id = "localhost"             # CHAVANNI_RP_ID; defaults to hostname
rp_name = "Chavanni"
allowed_origins = ["http://localhost:8765"]  # CHAVANNI_ORIGIN adds an extra origin
cookie_secure = true            # CHAVANNI_COOKIE_SECURE=0/1

[staleness_days]
cas_cams = 35
cas_kfintech = 35
cas_mfcentral = 35
zerodha_tradebook = 35
cdsl_dpc9 = 35
chavanni_csv = 90
amfi_nav = 3
nse_bhavcopy = 4
mf_portfolios = 40
corporate_actions = 4
```

| Section | Key | Default | Editable in Settings |
| --- | --- | --- | --- |
| `[web]` | `hostname`, `rp_id`, `rp_name`, `allowed_origins`, `cookie_secure` | `localhost`, hostname, `Chavanni`, localhost origins, `true` | No — config/env only; restart required (passkey, cookie and origin settings) |
| `[staleness_days]` | `cas_cams`, `cas_kfintech`, `cas_mfcentral` | `35` | Yes — one CAS statements field applies to all three sources when saved |
| `[staleness_days]` | `zerodha_tradebook`, `cdsl_dpc9` | `35` | Yes — one broker & depository statements field applies to both sources when saved |
| `[staleness_days]` | `chavanni_csv` | `90` | Yes — Chavanni CSV |
| `[staleness_days]` | `amfi_nav` | `3` | Yes — AMFI NAV feed |
| `[staleness_days]` | `nse_bhavcopy` | `4` | Yes — NSE Bhavcopy |
| `[staleness_days]` | `mf_portfolios` | `40` | Yes — MF portfolio disclosures |
| `[staleness_days]` | `corporate_actions` | `4` | No |

Config-only per-source values are honored while no Settings value is saved for that group. Saving a grouped Settings field writes the same value for every source in the group. When running locally via `chavanni start`, `[web]` host/origin/cookie overrides are applied in memory only and do not modify `config.toml`.

## What leaves your machine

Your ledger, statements, and PANs stay on your machine unless you connect something to it: a [phone webhook](#phone-webhooks-and-connected-apps) or a connected app. Chavanni downloads public market data from these services:

| Service | When | Request | Reveals holdings? |
| --- | --- | --- | --- |
| AMFI (`portal.amfiindia.com`) | `sync-nav`; immediate refresh after adding an unpriced fund/ETF | Public `NAVAll.txt` | No |
| NSE archives (`nsearchives.nseindia.com`, `niftyindices.com`) | `sync-bhavcopy`, `sync-equity-metadata`; immediate refresh after adding an unpriced stock/ETF/SGB | Daily bhavcopy and index constituents | No |
| NSE archives (`nsearchives.nseindia.com`) | `sync-corporate-actions`, **on by default** | Daily `PR<date>.zip` with every company's corporate actions, and the bhavcopy | No |
| **BSE (`www.bseindia.com`)** | `sync-corporate-actions`, only while you hold a share that only BSE lists | Daily price file for all shares | **Only that you hold such a share**, not which one |
| Protean CRA (`www.npscra.proteantech.in`) | **Off by default.** Only after enabling NPS NAV download: `sync-nav`/`sync-all` for held NPS schemes, `sync-nps-nav`, and immediate refresh after adding an unpriced NPS scheme | Public daily `NAV_File_DDMMYYYY.zip` | No |
| GitHub | `sync-mf-portfolios`, `sync-historical-nav`; immediate refresh after adding an unpriced fund/ETF | Public `india-mutual-funds-info` and `historical-mf-data` archives | No |
| GitHub Releases (`api.github.com`) | Desktop app update check (once every 24 hours, or when clicking **Check for updates**); disabled in sample mode or via `CHAVANNI_NO_UPDATE_CHECK=1` | `GET /repos/shantanugoel/chavanni/releases/latest` | No |
| mfapi.in | `sync-benchmark` | Fixed Nifty 50 proxy scheme `120716` | No |
| Yahoo Finance | `sync-benchmark` fallback; per-holding history if enabled | `^NSEI`, or held tickers | Only with per-holding lookups |
| **mfapi.in** | `sync-historical-nav` (also `sync-all` and post-import refresh) | **AMFI scheme code of each held fund/ETF** | **Yes**, unless per-holding lookups are off |
| **Yahoo Finance** | `sync-historical-equity` (also `sync-all` and post-import refresh) | **Ticker of each held stock/ETF/SGB** | **Yes**, unless per-holding lookups are off |

Every service also sees your IP address and request time. None of these requests carries a PAN, name, amount, or quantity. Sample mode makes no network requests.

### Phone webhooks and connected apps

Both are off until you set them up.

- **Phone webhook** (**Inbox → Alerts**): each alert goes to the service you choose: Telegram, ntfy, Discord, Slack, or your own address. **Alerts can contain a person's label, the names of holdings, and rupee amounts**, such as "Bosch Ltd is 35.1% of your portfolio (₹1,09,470 of ₹3,11,622)". Messages with a PAN or a 12-digit PRAN are not sent.
- **Connected apps and AI** (**Settings → Connected apps & AI**): an app with a token that can read gets the names, holdings, amounts, and masked PANs that its token allows. An AI app usually sends them on to its provider.

### Turning off per-holding lookups

In **Settings → Sync & Backups**, turn off **Per-holding price lookups** (API: `PATCH /api/settings/preferences` with `{"preferences": {"per_holding_lookups_enabled": "false"}}`). Fund history then comes only from the bulk `historical-mf-data` archive; stock/ETF/SGB history is not backfilled; daily prices still come from bhavcopy. It is on by default.

### PANs in URLs and logs

URLs and API filters identify a PAN only by the opaque `pan_id` from `/api/meta`. `chavanni web` and `chavanni mcp --http` reject any query containing a `pan`-like key or PAN-shaped key/value before authentication, returning a plain `400` with no-store headers. The SPA strips such parameters on load. Logs redact PAN-shaped text (including encoded forms) and MCP tokens (`chv_***`). Details are in [Architecture](architecture.md#security).

## Scheduled jobs and prices

Job times and enablement live in **Settings → Sync & Backups** as IST cron expressions in the database. For server deployments, `chavanni scheduler` is the only scheduler (Compose `scheduler` service or `chavanni-scheduler.service`); there are no cron timers. For local desktop use, `chavanni start` runs the scheduler inside the app's lifecycle automatically.

- **Impossible schedules are refused** if they cannot run within eight years (for example `0 0 30 2 *`); 29 February is accepted.
- **Missed runs catch up once.** On startup each enabled job whose scheduled time passed since its last success runs once, one after another. Changing a time to one already passed today does not trigger immediately. A queued or running job is not duplicated.
- **NSE gaps are filled.** `sync-bhavcopy` fetches the latest bhavcopy, then missing weekdays in the last 14 days (never before your first trade) for held stocks, ETFs, and SGBs. Market holidays are recorded as no-data; temporary errors retry next run.
- **Staleness uses the data date**, not run time: chips read `Prices as of 16 Dec · Last checked 23:30` (IST). A run that returns only old prices is shown as old.
- **Only holdings and benchmarks keep daily prices.** Prices are stored for instruments with ledger events (including sold-out and rebought holdings), benchmarks, and calculation inputs. After a web import, manual add, edit, or undo leaves a holding unpriced, one background refresh fetches current price and history; network failure does not fail the action. `chavanni import --commit` runs the refresh in the foreground and reports failures without changing the exit code.
- **NPS NAV feed** is off by default; see [NPS](nps.md).

## Backups and restore

Backups live under `<data_dir>/backups/`:

| Folder | Written by | Kept |
| --- | --- | --- |
| `daily/`, `monthly/` | `chavanni run backup` or scheduler | 14 daily, 12 monthly |
| optional second folder (`backup_second_dir`) | same backup job, copied after the local copy | 14 daily, 12 monthly, or 7 daily, 3 monthly when encrypted; only files this installation wrote are pruned |
| `pre-migration/` | `chavanni migrate` or a service upgrading schema | all |
| `pre-upgrade/` | desktop app starting on a newer version | all |
| `pre-restore/` | a restore, in the app or with `chavanni restore` | all |

Local copies use SQLite's online backup API and pass `PRAGMA integrity_check`. Daily, monthly, and second-folder copies are **database only** — they do not include the master key (so saved CAS passwords will not work), `config.toml`, or raw statements. Use an encrypted full backup to move or fully recover those.

If the database being replaced is damaged, its files are copied unchecked into `pre-restore/chavanni-pre-restore-<time>-unverified/` with a warning. A failing migration retry reuses an unchanged checked pre-migration copy.

### Restoring a local backup

**In the app:** press **Restore** next to a copy in **Settings → Sync & Backups → Database & Backups**. To restore an encrypted full backup, choose its file further down the same page. Other sessions are signed out. This browser normally stays signed in, but an encrypted full backup from another setup can ask you to sign in again. Connected-app tokens, the phone webhook, and plugins you uploaded are paused until you turn them on again.

If the scheduler runs separately, stop it first, because it keeps the database open:

```bash
docker compose stop scheduler                       # Docker Compose
systemctl --user stop chavanni-scheduler            # systemd
```

Start it again after the restore, with `start` in place of `stop`. Behind a web server such as Caddy or nginx, its upload limit also applies to encrypted backups; `deploy/Caddyfile` allows the 512 MiB that Chavanni accepts. Restore a larger one with the command line.

**With the command line:**

1. Stop everything using the database: web, scheduler, any `chavanni mcp` process, and running jobs. Restore refuses while another `chavanni` process holds the database, and other commands refuse to start during a restore.
2. Run restore:

   ```bash
   uv run chavanni restore ~/.local/share/chavanni/backups/daily/chavanni-2026-12-01.db
   ```

   Docker Compose:

   ```bash
   docker compose stop web scheduler
   docker compose run --rm web chavanni restore /data/backups/daily/chavanni-2026-12-01.db
   docker compose up -d
   ```

   The same command accepts a `pre-migration` file (run `chavanni migrate` afterwards if older) or a `pre-restore` bundle folder (to undo a restore).
3. Start the app again.

Restore checks that the file is readable SQLite, passes `PRAGMA integrity_check`, is a Chavanni database, and is not from a newer version. An older backup is upgraded on staging. Restore replaces the database, master key, config, installation id, and statements atomically: current state is saved to `pre-restore/`, then files are swapped by rename. Failure or Ctrl+C rolls back; a killed process is finished or undone on next start. The original backup is never modified.

### Diagnostics

**Settings → Sync & Backups → Diagnostics** shows versions, folders, and recent log lines that you can copy or download for a bug report. PANs, PRANs, and tokens are masked. Read it before you share it.

### Second backup folder

Set it in **Settings → Sync & Backups** (or `backup_second_dir` with `confirm_backup_second_dir` via `PATCH /api/settings/preferences`). It is unavailable in sample mode.

A `.chavanni-backup-folder` marker carrying this installation's id is written only by your own changes in Settings, never by a backup to a folder without one. A missing marker is always a failure, so an unmounted drive cannot silently receive copies. Re-save and confirm to mark a new drive. The data folder, config folder, `backups/`, and folders inside them are refused; same-drive or missing folders save with a visible warning. Another installation's folder is refused unless you explicitly choose **Use this folder for this installation**; its copies are untouched. If the folder is unavailable, unmarked, full, or read-only, the local backup still succeeds and Settings/Quality show the warning and latest good copy.

In Docker Compose the folder must be mounted into **both** services, outside `/data` and `/config`. Put this in `docker-compose.override.yml` next to `docker-compose.yml`, then enter `/second-backup` in Settings:

```yaml
services:
  web:
    volumes: ["/path/on/the/host:/second-backup"]
  scheduler:
    volumes: ["/path/on/the/host:/second-backup"]
```

#### Encrypting the second folder

Set a passphrase under **Second backup folder** in Settings, especially for a cloud drive or a disk that leaves your home. From the next backup on, each copy there is an [encrypted full backup](#encrypted-full-backup-and-recovery) (`chavanni-<date>.chavanni-backup`): it holds the database, master key, config, and saved statements, and restores on a new computer with only the passphrase.

- **Save the passphrase somewhere other than this computer.** Without it nobody can open the copies. If you are not sure you have it right, set it again: later copies use the new one, earlier copies keep the old one. To test a copy, restore it into empty folders: `CHAVANNI_DATA_DIR=/tmp/test-data CHAVANNI_CONFIG_DIR=/tmp/test-config uv run chavanni restore <file>`, then delete them.
- The app keeps the passphrase in its encrypted secrets so that scheduled backups can run. If it can't be read, for example after restoring an older database, backups to this folder **stop and ask for it** instead of writing readable copies. The local backup still runs.
- Unencrypted copies already in the folder stay until you choose **Delete unencrypted copies**, which is offered once a good encrypted copy exists. It also removes unfinished copies left by a backup that was killed, and says if readable files are still there because Chavanni did not write them, they were changed, or they could not be deleted. A cloud drive may keep deleted files in its trash.
- Each daily copy is a new full file, so a cloud drive uploads all of it every day. Settings shows its size. Uploading a file to restore it in Settings is limited to 512 MB; use `chavanni restore` for a larger one.
- Versions of Chavanni without this feature refuse the folder while encryption is on.
- Two computers must not back up to the same folder. After moving to a new computer, stop using the old one or give it another folder.

Backups on this computer are not encrypted, and neither is the live database, because the key would sit beside them. Use disk encryption (FileVault, BitLocker, or LUKS) to protect them.

### Original statements

Files you import are kept unencrypted (owner-only `0600`) under `<data_dir>/imports/`, named by SHA-256. They are never deleted automatically. They are included in encrypted full backups but not in the plain ledger CSV export.

Under **Original statements** in Settings you can turn off **Keep original statement files after import**, and delete the files already saved. Holdings, transactions, and undo do not need them. Without its file an import can't be re-read until you upload the file again, and a rejected or undone Inbox item can't be reopened. A file that a connected app sends to the Inbox is stored until you approve or reject the item. Backups made earlier may still contain deleted files. The choice applies to this installation and is not part of a ledger export.

### Encrypted full backup and recovery

`uv run chavanni backup-encrypted <file>` (alias `backup-full`), or **Download encrypted full backup** in Settings, writes one passphrase-protected file containing:

- a consistent database copy
- the master key
- `config.toml`
- the installation id
- every raw statement under `imports/` (subfolders included; symlinks refused)

It refuses an existing destination unless `--overwrite` is given. The CLI never takes the passphrase as an argument: it prompts twice or reads one line from stdin, requires at least 12 UTF-8 characters, and never logs or stores it. The file uses authenticated AES-GCM chunks with a scrypt-derived key; wrong passphrase, modified byte, reordered chunk, or truncation is refused without changing anything. Plaintext archives and master-key copies are never written to disk during backup; the finished file is read back and verified. Uncompressed size is capped at 2 GiB.

```bash
uv run chavanni backup-encrypted ~/chavanni-full-2026-12-19.chavanni-backup
uv run chavanni restore ~/chavanni-full-2026-12-19.chavanni-backup
```

Docker Compose:

```bash
docker compose stop web scheduler
docker compose run --rm -it web chavanni restore /data/chavanni-full-2026-12-19.chavanni-backup
# add --yes after the path if the machine already has data to replace
docker compose up -d
```

Everything is decrypted and checked (database integrity/schema, manifest, master key, statement names, size) before touching live data. Existing data is refused unless `--yes` is given; with `--yes`, current state is saved to `backups/pre-restore/` first. Raw statements restore with private modes. Restoring the master key makes saved CAS passwords work again.

Passkeys depend on the WebAuthn relying party (`localhost` or the configured hostname). Restored at the same address they work as before; after a hostname change use the recovery key under **Settings → Security & Secrets**, or `chavanni auth create-session` to register a new passkey.

## Security and access

- **Passkeys and recovery:** WebAuthn passkeys with a one-time 128-bit base32 recovery key (stored as a scrypt hash). Recovery login grants a restricted session that can register a replacement passkey. Without a full session, registration needs a 15-minute single-use `chavanni auth bootstrap` token in `chavanni web` mode. In local desktop mode (`chavanni start`), sign-in uses a short-lived local loopback handoff and passkeys are optional. Only one unused recovery key exists at a time.
- **Sessions:** only SHA-256 session hashes are stored. Settings lists active sessions and can sign out one or all others. Removing a passkey signs out all other sessions. The cookie is `__Host-chavanni_session` (`Secure; HttpOnly; SameSite=Strict` with `CHAVANNI_COOKIE_SECURE=1`); full sessions last 7 days. Unsafe methods enforce `Sec-Fetch-Site`/`Origin`/`Referer` checks.
- **Brute-force slowing:** wrong recovery keys and bootstrap tokens are rate limited per address and globally: from the 5th failure per address (25th overall), each failure adds a wait doubling from 30 s to 15 min, returning `429` with `Retry-After` even for a correct secret during the wait. Counters are in memory in one web process; a second web server on the same data folder refuses to start. The owner can still create a session from a host shell or restart the server.
- **Proxy trust:** Compose sets `CHAVANNI_FORWARDED_ALLOW_IPS="*"`, so uvicorn trusts the leftmost `X-Forwarded-For` value for per-address limits. Use a proxy that overwrites the header (Caddy does) or narrow `CHAVANNI_FORWARDED_ALLOW_IPS` to the proxy addresses. The global limit still applies.
- **Browser headers:** every response carries a strict same-origin CSP (inline `style` attributes allowed for charts; no inline scripts or `<style>`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, and cross-origin isolation headers. API and `/mcp` responses are `no-store`; hashed assets are immutable; the SPA shell is `no-cache`. `/docs`, `/redoc`, and `/openapi.json` are disabled; use `chavanni export-openapi`.
- **Request and parser limits:** sign-in 16 KB, JSON and `/mcp` 4 MB, imports 54 MB, GET/HEAD/DELETE/OPTIONS bodies 16 KB; over-limit requests get `413` and a closed connection; unauthenticated requests get `401` without reading the body. Uploads cap at 50 MB. Excel workbooks and PDFs parse in a memory- and time-limited child process (1 GiB address space, 60 s for workbooks, 300 s for PDFs; at most one child at a time, others wait up to 60 s). Passwords go over stdin, never arguments or environment. Results are JSON, never pickle.
- **Safe retries:** manual forms use random idempotency keys; retrying after a lost connection returns the same saved result, and conflicting reuse is refused.
- **Secrets:** saved CAS passwords are encrypted with AES-256-GCM (`AAD = name`) using a 32-byte master key from `$CREDENTIALS_DIRECTORY/chavanni-master-key` (`systemd-creds`) or `~/.config/chavanni/master.key` (rejected if group/other readable). Encrypting only secrets keeps database backups credential-safe without SQLCipher on read-only WAL connections.
- **MCP tokens:** tokens expire by default in 365 days (1–3650 days or never) and can be limited to selected PANs. Limited tokens cannot read other PANs; results show scope `"Selected PANs"` and naming another PAN is an error. Hashes use constant-time comparison; expired/revoked tokens get `401`. `chavanni mcp` over stdio has no token or PAN limit because it runs as you and reads the DB directly. `chavanni mcp --http` binds `127.0.0.1` by default and serves plain HTTP; binding elsewhere sends Bearer tokens and data unencrypted and prints a warning — use a TLS reverse proxy or serve `/mcp` through `chavanni web` behind Caddy. See [CLI & MCP](cli-and-mcp.md).
