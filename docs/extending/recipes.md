# Broker recipes

A broker recipe maps an exact broker CSV or Excel export to Chavanni's import fields. It is data only — no Python, no WASM, no network. Load a recipe and matching files import directly in **Inbox → Import**.

Three recipes ship bundled (disabled or enabled from **Settings → Extensions → Broker Recipes**):

- [Groww — Stocks Order History](../../src/chavanni/core/ingest/recipes/bundled/groww_stocks_order_history.toml)
- [Kuvera — Mutual Fund Trades](../../src/chavanni/core/ingest/recipes/bundled/kuvera_mf_trades.toml)
- [Upstox — Equity Tradebook](../../src/chavanni/core/ingest/recipes/bundled/upstox_equity_tradebook.toml)

## Make a recipe from a file

1. Upload the broker export in **Inbox → Import** until the preview shows unmapped columns.
2. Open **Contribute this format**. Chavanni generates a local `.toml` recipe and a 100% made-up sample file from the column headings and the broker's words for purchases, sales and order states. Other words in rows you left out, such as "Transfer to" a person, aren't copied. Nothing is uploaded.
3. Inspect and edit the TOML if needed, then save it in your own repo.
4. Load it via **Settings → Extensions → Broker Recipes → Load .toml recipe**.

User-loaded recipes are always marked **Unverified**, even if the file says otherwise. Exact-heading match is based on the ordered raw column headings; saved manual column mappings always take priority.

## Recipe anatomy

```toml
schema_version = 1
id = "my_broker_tradebook"
name = "My Broker — Tradebook"
broker = "My Broker"
report_name = "Tradebook"
status = "community"          # ignored on upload; user recipes are always unverified
file_kind = "csv"             # csv | xlsx
kind = "shares_etf"           # shares_etf | mutual_fund
default_account = "My Broker"
download_hint = "Reports → Tradebook → CSV"
columns = ["Trade Date", "Scrip", "ISIN", "Side", "Qty", "Price", "Value"]
fields  = ["date",       "name",  "isin", "type", "quantity", "price", "amount"]
date_order = "dmy"            # dmy | mdy
type_source = "column"        # column | quantity_sign | buy_sell_columns | all_purchases
amount_basis = "before_charges" # before_charges | after_charges
charges_are_credits = false

[words]
BUY = "buy"
SELL = "sell"
```

For Excel exports add `sheet = "Sheet1"` (not allowed for CSV). Use `[status_words."Order status"]` to skip or keep rows by a status column:

```toml
[status_words."Order status"]
Executed = "use"
Cancelled = "leave_out"
```

### Fields

`columns` and `fields` must have the same length, position by position. Supported field meanings:

`date`, `type`, `name`, `isin`, `ticker`, `quantity`, `buy_quantity`, `sell_quantity`, `price`, `amount`, `fees`, `stt`, `transaction_id`, `account`, `ignore`.

Required mappings: one `date`; at least one of `name` / `isin` / `ticker`; at least one of `price` / `amount`; and `quantity` unless `type_source = "buy_sell_columns"` (which requires both `buy_quantity` and `sell_quantity`). Each meaning except `ignore` and `fees` may appear only once.

`status_words` values are only `use` or `leave_out`; `words` values are only `buy`, `sell`, or `leave_out`. Type words like `switch`, `dividend`, `bonus`, and `split` are restricted and can only be `leave_out`.

Recipe files are limited to 64 KiB. `id` must be 2–64 lowercase letters, digits, hyphens, or underscores. Recipes may not contain PAN-shaped text or control characters.

## Test and use it

- **Local check:** upload the recipe, then import a real export in **Inbox → Import** and compare the preview row count and totals with the broker's export. Check a few dates, quantities, and amounts.
- **Install:** **Settings → Extensions → Broker Recipes → Load .toml recipe**. Toggle a recipe off/on or remove a user recipe there.
- **Do not cover a bundled ID:** user recipes cannot use a bundled recipe's `id`.
- **Share it:** open a [Broker Recipe issue](https://github.com/shantanugoel/chavanni/issues/new?template=broker-recipe.yml) and attach the `.toml` plus the synthetic sample. See [File formats](../../CONTRIBUTING.md#file-formats) for what to test and what's safe to share.

See also: [Extending Chavanni](README.md) · [User guide](../user-guide.md) · [CLI & MCP](../cli-and-mcp.md)
