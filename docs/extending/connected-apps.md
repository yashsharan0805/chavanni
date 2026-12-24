# Connected apps and AI agents

A connected app is any program you run yourself — a script, an AI agent, n8n, or an email fetcher — that talks to your Chavanni server over the REST API or MCP using a scoped Bearer token. It runs outside Chavanni, so it **can send what it reads elsewhere**. Chavanni shows this warning when you create a token.

Use a connected app when you need to read portfolio data externally, submit statements, or propose changes without installing code inside Chavanni.

## Setup

1. In **Settings → Connected apps & AI**, turn on **Connected apps & MCP HTTP access**.
2. Create a token there, or from the CLI:

   ```bash
   uv run chavanni mcp-token create \
     --label "My agent" \
     --preset read-only \
     --expires-in-days 90
   ```

   Presets: `read-only` (`read`), `submit-only` (`submit`), `ai-agent` (`read`, `submit`, `propose`), or pass `--permission` repeatedly for a custom scope. Add `--pan-id <id>` to limit PANs. Tokens default to 365 days; `--no-expiry` is available.
3. Call the server with `Authorization: Bearer chv_...`. The token is shown once at creation.
4. Restore safety: restoring a backup pauses every token until you resume it in Settings or with `chavanni mcp-token resume <id>`.

The default local server is `http://chavanni.localhost:8765`; use your configured HTTPS domain for Docker/remote installs. `/api/ext/*` accepts Bearer tokens only — never browser cookies or `?pan=` parameters.

## REST examples

```bash
export CHAVANNI_URL="http://chavanni.localhost:8765"
export CHAVANNI_TOKEN="chv_..."

# List PANs visible to this token
curl -s "$CHAVANNI_URL/api/ext/pans" \
  -H "Authorization: Bearer $CHAVANNI_TOKEN"

# Read the overview for one opaque pan_id
curl -s "$CHAVANNI_URL/api/ext/overview?pan_id=$PAN_ID" \
  -H "Authorization: Bearer $CHAVANNI_TOKEN"
```

Read endpoints mirror the MCP read tools: `/api/ext/overview`, `holdings`, `lots`, `events`, `reconcile`, `realized-gains`, `tax-harvesting`, `income`, `look-through`, `corporate-action-feed`, `data-health`, `unmatched-sales`, `jobs`, and `pans`.

Write and operational endpoints:

- `GET /api/ext/statement-schema` — `statement-v1` JSON Schema and examples.
- `POST /api/ext/submit/statement` — queue a `statement-v1` payload.
- `POST /api/ext/submit/file` — queue a PDF/CSV/XLSX file (multipart, ≤20 MiB).
- `POST /api/ext/propose/corporate-action` — queue corporate-action proposals ([fields](../cli-and-mcp.md#corporate-action-fields)).
- `POST /api/ext/propose/transaction-changes` — queue bulk transaction edits/deletions.
- `POST /api/ext/app-runs` — record a bounded run summary shown under Settings.

Every write waits in **Inbox → To review** unless you explicitly enable **Auto-apply CAS** for that submit token and all six safety checks pass (core CAS parser, saved password, clean/known accounts, PAN scope, active token, and DKIM-matched email channel).

Example — submit a statement file:

```bash
curl -s -X POST "$CHAVANNI_URL/api/ext/submit/file" \
  -H "Authorization: Bearer $CHAVANNI_TOKEN" \
  -F "file=@statement.pdf" \
  -F "channel=direct"
```

The full endpoint list, permission details, and auto-apply checks are in [CLI & MCP → Connected apps REST API](../cli-and-mcp.md#connected-apps-rest-api-apiext).

## MCP and AI agents

- **Remote/local HTTP agent:** point an MCP client at `${CHAVANNI_URL}/mcp` using the same Bearer token as a Streamable HTTP header. Tokens enforce PAN scope and permissions; paused tokens return `403`.
- **Local stdio client:** `chavanni mcp` runs as your user against the local database with no token or PAN limits; pass `--read-only` to restrict it. Settings → Connected apps & AI can copy a local stdio client configuration.
- Example agent workflow: list holdings and realized gains with read tools, then propose transaction edits with `propose_transaction_changes` (up to 200 changes) for review in Inbox.

Permission presets:

| Preset | Permissions | Use |
| --- | --- | --- |
| `read-only` | `read` | Dashboards, analysis, read tools |
| `submit-only` | `submit` | File/statement fetchers that must not read your portfolio |
| `ai-agent` | `read`, `submit`, `propose` | Full assistant workflow, all writes reviewed |

CLI token management: `chavanni mcp-token list`, `pause`, `resume`, `revoke`.

## Example app in this repo

[`apps/imap-cas`](../../apps/imap-cas/README.md) is the official standalone IMAP CAS fetcher. It runs read-only over IMAP, verifies DKIM signatures, and submits PDF attachments with a submit-only token. Copy its config and run it with cron, Docker Compose, or systemd.

See also: [Extending Chavanni](README.md) · [CLI & MCP](../cli-and-mcp.md) · [WASM plugins](wasm-plugins.md) · [Alerts & webhooks](alerts-and-webhooks.md)
