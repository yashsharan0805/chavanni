# Extending Chavanni

Chavanni stays small and safe by giving each extension job the simplest tool that fits. Pick the method that matches what you need; you rarely need code.

## What to use when

| I want to… | Use | Writes ledger? | Build guide |
| --- | --- | --- | --- |
| Import a broker CSV/Excel format Chavanni doesn't recognise | **Broker recipe** | No — feeds the normal import preview/commit | [Broker recipes](recipes.md) |
| Show a custom card, raise an Inbox alert, or propose a change from portfolio data | **WASM plugin** | No — proposals wait in Inbox | [WASM plugins](wasm-plugins.md) |
| Connect my own script, app, AI agent, or email fetcher | **Connected app** | Only by submitting/proposing into Inbox | [Connected apps](connected-apps.md) |
| Turn a shipped parser/proposer on or off, or replace the proposer with my own agent | **Built-in extension** | No — reviewed like everything else | [Built-in extensions](built-ins.md) |
| Get notified when a rule trips | **Alert rules & webhooks** | No — reads portfolio data and sends notifications | [Alerts & webhooks](alerts-and-webhooks.md) |
| Run jobs, manage tokens, back up, or use MCP from a terminal | **CLI** | Yes, through explicit ledger commands | [CLI & MCP](../cli-and-mcp.md) |

**Rules of thumb**

- **Data only? Recipe.** If a spreadsheet export can be mapped by column names, don't write code.
- **Compute or display something in-app? WASM plugin.** Plugins run offline in a sandbox and can only return cards, alerts, proposals, and logs.
- **Your own program or agent? Connected app.** It runs outside Chavanni and talks to the local REST/MCP endpoints with a scoped token.
- **Only need thresholds and a phone ping? Alert rules + webhook.** No extension code.

## Core or extension?

If a method in the table does the job, use it. A change belongs in core only when it:

- changes the ledger, lots, tax rules, valuation or totals, which every screen, export and API must agree on;
- improves a shared screen or flow that most households need; or
- lets extensions do something they can't do yet. Propose the smallest addition.

For US shares, for example, lot costs, currency conversion and tax rules are core, while a broker's CSV layout is a recipe. A parser or proposer that a recipe can't express is a [built-in](built-ins.md#contributing-a-built-in), which is reviewed like core.

New core features and built-ins start with a [proposal](../../CONTRIBUTING.md#propose-first).

## Community extensions

Plugins and connected apps live in their authors' own repos. To list yours here, open a PR that adds a link and one line about it. Chavanni doesn't review or support listed extensions.

None listed yet.

## Safety rules

1. **No extension writes the ledger directly.** Changes go through **Inbox → To review** with a before → after preview and undo. The one exception is opt-in auto-apply for clean CAS PDFs.
2. **WASM plugins are offline.** They receive only declared, privacy-safe views and settings; they get no network, filesystem, or secrets. Unverified uploads can raise Inbox alerts but never trigger external webhooks.
3. **Connected apps are different.** They run outside Chavanni, so they can send what they read elsewhere. The app warns you when creating a token.
4. **No extension HTML or JavaScript in Chavanni.** Cards are drawn by Chavanni from structured data.
5. **Built-ins have no special powers.** Proposers can be turned off, and another producer can do the same job through the same contract.
6. **Money is a decimal string.** Never send floating-point amounts across an extension contract.
7. **Missing data is stated.** Don't turn missing inputs into zero or "no findings".
8. **Chavanni holds no AI model keys.** AI agents bring their own model and use scoped tokens.

## Common workflow

- **Recipes:** generate or write a `.toml`, load it in Settings → Extensions, verify preview totals.
- **Plugins:** build `plugin.wasm`, test on sample data with `chavanni ext test`, zip `manifest.toml` + `.wasm`, install in Settings → Extensions.
- **Connected apps:** enable HTTP access, create a least-privilege token, call `/api/ext/*` or `/mcp`.

Start with the guide for your method, or see the full [CLI & MCP reference](../cli-and-mcp.md) for every endpoint and command.
