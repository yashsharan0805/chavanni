# Chavanni documentation

Chavanni is a local-first Indian portfolio and tax workbench for a multi-PAN household. It runs on your own Mac or Linux machine, keeps an append-only ledger in local SQLite, and uses only public market-data feeds.

## Start here

| I want to… | Read |
| --- | --- |
| Install Chavanni and sign in | [Getting started](getting-started.md) |
| Import statements, review holdings, run reports | [User guide](user-guide.md) |
| Back up, restore, or check what leaves my machine | [Operations, backups & security](operations.md) |
| Use the command line or connect an AI client | [CLI & MCP](cli-and-mcp.md) |
| Get unstuck | [FAQ](faq.md) |

## Reference

| Topic | What it covers |
| --- | --- |
| [Architecture](architecture.md) | Processes, schema, ledger replay, imports, analytics, and security boundaries |
| [Tax rules](tax-rules.md) | Dated Indian tax rules, evidence levels, sources, and known gaps |
| [Tax examples](tax-examples.md) | Worked examples used as permanent regression tests |
| [NPS](nps.md) | NPS holdings, scheme changes, charges, NAV feed terms, and tax limits |
| [Design system](design-system.md) | Tokens, themes and how to add one, components and the rules for using them |
| [Design language](design-language.md) | Visual tokens, typography, number formatting, accessibility, and copy |
| [AMFI fund class decisions](amfi-fund-class-decisions.md) | Evidence and decisions behind mutual-fund tax classification |
| [Development](development.md) | Setup, throwaway data, checks, test policy, privacy scan, CI, and releases |

## Extending Chavanni

| I want to… | Read |
| --- | --- |
| Choose how to extend Chavanni | [Extending overview](extending/README.md) |
| Map a broker CSV/Excel export | [Broker recipes](extending/recipes.md) |
| Build a sandboxed WASM plugin | [WASM plugins](extending/wasm-plugins.md) |
| Understand or replace shipped built-ins | [Built-in extensions](extending/built-ins.md) |
| Connect my own script or AI agent | [Connected apps](extending/connected-apps.md) |
| Configure Inbox alerts and webhooks | [Alerts & webhooks](extending/alerts-and-webhooks.md) |
| Use the CLI or full REST/MCP reference | [CLI & MCP](cli-and-mcp.md) |

## Project

- [Contributing](../CONTRIBUTING.md) — bugs, proposals and pull requests
- [Changelog](../CHANGELOG.md)
- [GitHub Issues](https://github.com/shantanugoel/chavanni/issues) — bug reports and planned work
- [License](../LICENSE) — MIT
- [Third-party notices](../THIRD_PARTY_NOTICES.md) — design systems, icons and fonts by others
