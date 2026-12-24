# Alert rules and webhooks

Alert rules watch your ledger and raise Inbox alerts. A webhook can then send alerts to your phone or chat. This is the no-code extension path — no plugin or external app needed.

## Built-in alert rules

Open **Inbox → Alerts**. Five fixed typed rules are available. Toggle each on/off, choose its severity (`info`, `warning`, or `action`), and adjust its settings:

| Rule | Fires when | Settings |
| --- | --- | --- |
| **112A headroom left** | Unused Section 112A LTCG tax-free headroom is above your threshold | Minimum headroom (INR), optional MM-DD window start/end (for example `03-01` to `03-31`) |
| **Statement older than limit** | An account's latest statement import age exceeds its staleness limit | Optional max age in days (blank uses the account/statement setting) |
| **Price feed stale** | A selected market price/NAV feed's data date is older than its limit | Optional max age days; choose `sync-nav`, `sync-bhavcopy`, and/or `sync-benchmark` |
| **Holding concentration** | One holding exceeds a percentage of the portfolio | Max % (default 25) and scope (`family` or `per_pan`) |
| **Corporate action waiting for review** | A corporate-action proposal or notice is waiting in Inbox | None |

Use **Run now** after changing settings, or wait for the scheduled alert evaluation. Active alerts are listed in Inbox; you can dismiss, snooze, or reopen them.

## Phone webhooks

In the same **Inbox → Alerts** screen, configure one webhook destination. Presets:

- **Telegram** — bot token + chat ID
- **ntfy** — server URL (default `https://ntfy.sh`), topic, optional access token
- **Discord** — Discord webhook URL
- **Slack** — Slack incoming webhook URL
- **Custom** — any HTTPS endpoint; optional auth header, content type, and body template with the placeholders `{title}`, `{body}`, and `{link}`

Choose a **minimum severity** so lower-priority alerts stay in Inbox only. Webhook configuration is off by default; save it, then use **Send test** to verify delivery. Credentials are stored as encrypted secrets, and logs redact tokens.

Safety details:

- Outbound requests are restricted by the safe-egress helper. Local/private-network destinations (for example self-hosted ntfy on your LAN or Tailscale) require explicitly enabling the local-address option.
- Webhook settings cannot be changed in Sample Data mode, and sample mode sends no network requests.
- Restoring a backup pauses the webhook until you resume it, preventing old alerts from being delivered against a restored database.
- Failed deliveries can be retried from the alert; delivery uses bounded retries/backoff.

For a scripted or custom route, use a [connected app](connected-apps.md) with a read-only token and call `/api/ext/*` or MCP, or point a custom webhook at your own service.

See also: [Extending Chavanni](README.md) · [User guide → Navigation, scope and privacy](../user-guide.md#navigation-scope-and-privacy) · [Operations & security](../operations.md)
