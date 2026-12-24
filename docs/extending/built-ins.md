# Built-in extensions

Built-in extensions are Python shipped inside Chavanni. They use the same reviewed-write contracts as other producers, but they are **not loadable plugins** — you can't drop arbitrary Python into an installed app. Several can be switched off and replaced by your own producer.

## Shipped built-ins

| Built-in | What it does | You can… |
| --- | --- | --- |
| **MFCentral detailed CAS parser** | Parses MFCentral Detailed CAS PDFs (1 Jan 2023 onwards) in **Inbox → Import** | Use it automatically; it has no user toggle |
| **Corporate-action proposer** (`builtin:corporate_actions`) | Reads NSE corporate-action feeds and BSE-only bhavcopy data, then proposes splits, bonuses, ISIN changes, and notices in Inbox | Toggle off, **Run proposer now**, or replace it with an AI agent |
| **Alert rules** | Five fixed typed checks over the ledger (112A headroom, stale statements, stale price feeds, holding concentration, corporate-action review) | Enable/disable and tune thresholds in Inbox → Alerts |

### Corporate-action proposer

- Data feeds are separate from the proposer. Keep **Corporate-action data (NSE & BSE)** enabled in **Settings → Sync & Backups** if you want exchange facts downloaded.
- The proposer itself lives under **Settings → Extensions → Corporate-action proposer**. Turn it off or run it manually there.
- Proposals always wait in **Inbox → To review** — no direct ledger writes.

**Replace it with your own AI agent or script:**

1. Leave corporate-action data sync enabled.
2. Turn **Corporate-action proposer** off.
3. Create a token with only `read` and `propose` permissions:
   ```bash
   uv run chavanni mcp-token create --label "Corporate Actions Agent" --permission read --permission propose
   ```
4. Tell your agent to call `get_corporate_action_feed` (with `held_only=true`) and `get_holdings`, verify official exchange circulars, and call `propose_corporate_action` with exact operations and evidence. Review and approve in **Inbox → To review**.

The full walkthrough is in [CLI & MCP → Use your own agent for corporate actions](../cli-and-mcp.md#use-your-own-agent-for-corporate-actions).

### MFCentral CAS parser

The MFCentral Detailed CAS parser is a core built-in used during CAS import. Request a **Detailed** CAS (not summary) from MFCentral for periods from 1 Jan 2023. See [User guide → Importing statements](../user-guide.md#importing-statements).

## Contributing a built-in

First check [Core or extension?](README.md#core-or-extension) and open a [proposal](../../CONTRIBUTING.md#propose-first). New parsers also need a [real file and a safe test file](../../CONTRIBUTING.md#file-formats). Then follow the same contracts as other extensions:

- Parsers live under `src/chavanni/core/ingest/parsers/` and register through the parser interface.
- Proposals use the review-queue/change-set contract instead of writing the ledger directly.
- Built-in extension behavior lives under `src/chavanni/core/extensions/` (for example `corporate_action_proposer.py`).

See [Architecture](../architecture.md) and [Development](../development.md). For user-installable code without changing core, build a [WASM plugin](wasm-plugins.md) or a [connected app](connected-apps.md).

See also: [Extending Chavanni](README.md) · [Alerts & webhooks](alerts-and-webhooks.md)
