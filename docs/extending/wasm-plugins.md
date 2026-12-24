# WASM plugins

A plugin is a small WebAssembly module that reads a privacy-safe portfolio view and returns structured cards, Inbox alerts, proposals, and logs. Plugins run offline in an isolated sandbox with **no network, filesystem, or secret access**. Chavanni draws the card data itself — plugins never inject HTML or JavaScript.

Use a plugin when a recipe or built-in can't do the job: for example a computed asset-mix card or a goal projection.

## What a plugin can read and return

- **Views:** `holdings` or `overview` (declare only what you need in `views`). Views mask PANs, PRANs, and account numbers.
- **Outputs:** `cards` (shown on Overview), `alerts` (shown in Inbox → Alerts), `proposals` (wait in Inbox → To review), and `logs`.
- **Settings:** typed fields declared in the manifest and edited in Settings → Extensions.

## Quick start from an example

Two complete, copyable plugins live in the repository:

- [`plugins/asset-drift`](../../plugins/asset-drift/README.md) — TypeScript/AssemblyScript: reads `holdings`, returns a card and alert.
- [`plugins/goal-projection`](../../plugins/goal-projection/README.md) — Rust: reads `overview`, runs a deterministic Monte Carlo simulation and returns a card.

Copy one into your own repo, rename its `id` and entry points, and build for `wasm32-wasip1`:

```bash
# Build for wasm32-wasip1 (AssemblyScript or Rust)
pnpm install --frozen-lockfile   # asset-drift
pnpm run build
# or
cargo build --target wasm32-wasip1 --release
cp target/wasm32-wasip1/release/chavanni-plugin-goal-projection.wasm plugin.wasm
```

Test and zip the two files that are allowed in an upload:

```bash
uv run chavanni ext test . --json   # offline; runs on built-in sample data
zip my-plugin.zip manifest.toml plugin.wasm
```

`chavanni ext test` needs a source checkout/env. In the installed app, upload the ZIP from **Settings → Extensions → Install local plugin (.zip)**. It appears as **Unverified** and starts switched off; preview it on sample data before enabling.

## Manifest

`manifest.toml` is strictly validated. Allowed top-level keys:

`schema_version` (must be `1`), `id`, `name`, `version`, `description`, `author`, `wasm_file`, `views`, `outputs`, `settings`.

```toml
schema_version = 1
id = "my_plugin"
name = "My plugin"
version = "1.0.0"
description = "What this plugin shows"
author = "You"
wasm_file = "plugin.wasm"
views = ["overview"]        # holdings | overview
outputs = ["cards"]         # cards | alerts | proposals

[[settings]]
key = "threshold_pct"
label = "Threshold (%)"
type = "decimal"            # decimal | integer | boolean | string | select
default = "5"
min = "1"
max = "50"
help = "Shown in Settings → Extensions."
```

- `id` must match `^[a-z0-9][a-z0-9_-]{1,39}$`; `version` must be semver.
- Settings support `decimal`, `integer`, `boolean`, `string`, and `select` (`options` list + `default`). Up to 20 settings.
- Keys like `network`, `http`, `secrets`, `filesystem`, and `env` are rejected.

## Contract

Input arrives as JSON on **WASI stdin**:

```json
{
  "schema_version": 1,
  "run_date": "2026-06-15",
  "settings": {"threshold_pct": "5"},
  "views": {"overview": {"...": "privacy-safe values"}}
}
```

Output is JSON on **WASI stdout**:

```json
{
  "schema_version": 1,
  "cards": [],
  "alerts": [],
  "proposals": [],
  "logs": []
}
```

The full machine-readable schema is [`plugin-contract-v1.json`](../../src/chavanni/core/extensions/plugin-contract-v1.json). Money and quantities are **decimal strings**, never floats. Limits: at most 3 cards, 10 alerts, 5 proposals, 50 logs; keep decimal values as strings. Your WASM file must be ≤2 MiB, and the ZIP may contain only `manifest.toml` and the declared `.wasm` file at its root (≤2 MiB total, ≤10 entries, no symlinks/encryption).

## Lifecycle and safety

- **Global kill switch:** Settings → Extensions can turn off all plugins, hiding plugin cards and pausing scheduled runs without erasing settings.
- **Starts off:** enabling shows the plain-language permissions and a sample-data preview first. Bundled plugins also start off.
- **Bundled IDs are reserved:** an uploaded ZIP can't shadow a bundled plugin.
- **Failures pause the plugin:** repeated failures pause it and surface the error in Settings/Data Health. A `retry_key` used again for a different proposal is a failure; leave it out, or change it with the proposal.
- **Unverified limits:** uploaded plugins can raise Inbox alerts but cannot trigger external webhooks. An alert about a proposal of theirs stays in Inbox too.
- **Runs:** scheduled by the app, after enabling, and via **Run now**. Plugins execute in a separate limited child process.

See [`examples` in the repo](../../plugins) and [Extending Chavanni](README.md) · [Alerts & webhooks](alerts-and-webhooks.md) · [Connected apps](connected-apps.md)
