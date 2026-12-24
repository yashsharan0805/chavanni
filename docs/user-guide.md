# User guide

Chavanni is an end-of-day portfolio tracker and tax worksheet. It keeps an append-only ledger of every transaction and shows where each figure comes from.

## Navigation, scope and privacy

- **Left rail:** **Portfolio** — Summary, Holdings, Quality, Look-through; **Operations** — Inbox, Reconcile; **Tax & System** — Tax, Settings. Counts and warning badges show items needing attention.
- **Scope bar:** choose **Family** or one PAN, and a bucket (`All`, `MFs`, `Stocks`, `ETFs`, `NPS`, `Fixed/Gold`). The selection stays visible across pages.
- **Privacy:** press `P` or use the privacy button to mask every rupee amount with fixed-width `₹ •••••` placeholders. PANs are always masked to `••••••XXXX`; an eye button reveals one PAN, while privacy mode hides all of them. NPS PRANs are masked the same way. Pickers show only labels and masked PANs.
- **Keyboard:** `Ctrl/Cmd+K` opens the command palette, `/` filters the active table, `?` shows shortcuts, `Esc` closes panels and dialogs, and `g` + `o/h/d/t/i/r/l/s` jumps to a screen.
- **Holding detail:** selecting a row opens a detail panel. On wide screens it sits beside the table; on narrow screens it becomes a modal slide-over. It shows tax class, valuation history, open FIFO lots, events, and actions such as **Enter cost & date**, **Edit**, and **Delete**.

## Importing statements

Supported files:

- Password-protected **CAMS / KFintech / MFCentral mutual-fund CAS PDFs** (use a detailed CAS, not a summary CAS; MFCentral supports Detailed CAS from 1 Jan 2023 onwards)
- **NSDL / CDSL demat CAS PDFs**
- **Zerodha Console Tradebook CSV/XLSX**
- **CDSL Easi DPC9 and UDiFF CSV**
- Universal **Chavanni CSV** and column-mapped CSV/Excel files

In **Inbox → Import**, preview files before anything is written. The preview groups rows as `+ New`, `= Duplicate`, `Already counted`, `≈ Settles existing broker trades`, `? Needs answer`, and `! Conflict`, and shows the account/PAN routing. Commit stays disabled until required answers are chosen.

- **Passwords:** saved CAS passwords are encrypted locally and can unlock later files. PDFs and workbooks are parsed in a bounded child process, so a bad or oversized file returns a plain error without taking the server down.
- **Duplicates and conflicts:** matching rows are detected across statements and files. Conflicts show old and new values; skipped conflict choices are remembered as "skipped before" on later imports.
- **Account ownership:** a row belongs to the chosen PAN, else to the PAN in the file. Folio numbers, demat numbers, and PRANs are normalized. A real number owned by another single holder is refused with masked PANs; joint-holder rows go into the joint account. Made-up names held by another PAN get `<name>-<last4>`.
- **Depository statements and broker trades:** CDSL/NSDL rows are matched to broker trades for the same PAN and instrument within five calendar days. Statement balances add only units not already explained; a balance adding zero units is not a purchase. A sale with no earlier purchase is not treated as a zero-cost gain — it is listed as needing a cost, date, price, or earlier purchase.
- **Column matching:** map unknown CSV/Excel columns yourself. Saved mappings are reused when columns match.

**Inbox → History** lists committed imports and lets you review, reverse (undo) an import, and re-read a saved file after a parser fix. Undo replays the remaining imports and preserves edits, deletions, and manual entries; new unmatched disposal units need confirmation. Imports from older versions or sharing an instrument with another import may not be undoable.

Removing a holding from Holdings does not make a later file re-add it. Tick **Ignore in future CAS / broker imports** to keep skipping it; restore ignored instruments under **Settings → Sync & Backups → Ignored Instruments**. Undo every import holding those rows (or enter the transaction by hand) to bring a removed holding back.

## Holdings, lots and manual entries

**Holdings** has three views:

- **Positions** — current holdings with weight, units, average cost, price/NAV, and market value.
- **Open lots** — FIFO lots with acquisition date, units, cost, and holding term.
- **Ledger events** — every transaction, edit, and reversal in the append-only ledger.

**Add manual transaction or asset** records buys, sells, opening balances, dividends, interest, splits, bonuses, EPF/PPF deposits and withdrawals, SGB issues, transfers, and stated balances. Forms show only event types valid for the chosen asset kind. Numbers use plain ASCII decimals; dates are `YYYY-MM-DD` and not in the future (IST).

**Fixed deposits:** Select **Fixed Deposit**. Enter the optional FD account or receipt reference to distinguish deposits under the same bank account, along with optional annual interest rate and maturity date. Use the same owner and account for later entries. Give each deposit without a reference a distinct name (do not reuse the name of a closed deposit without a reference). Record the principal as `CONTRIBUTION`, interest retained in the deposit as `INTEREST`, and money taken out as `WITHDRAWAL`. At maturity, record any final interest credit separately, then withdraw the recorded balance.

Open the holding to see recorded principal, credited interest, withdrawals, and the current balance. **Edit FD details** updates the reference, annual rate, or maturity date. Recorded movements determine the balance; if a deposit's maturity date has passed or no interest has been recorded for a year, the holding is marked estimated and excluded from XIRR until updated. FD interest appears in Income only when an `INTEREST` credit is recorded (accrued-only interest and TDS are not modeled).

For **Chavanni CSV** (column-mapped CSV/XLSX is not supported for FDs), add the optional `fd_reference` column and use the same reference and bank account on each row. Keep leading zeros in the reference. Use `kind=fixed_deposit`, an explicit INR `amount`, and blank ISIN and ticker fields. Quantity and price can be blank or set to `1`. An updated file can include previous entries. The preview skips exact matches and flags changed same-day amounts for review.

```csv
account,pan,kind,name,event_type,trade_date,amount,fd_reference
Example Bank,ABCDE1234F,fixed_deposit,Example Bank FD 1,CONTRIBUTION,2026-04-10,100000.00,FD-0001
Example Bank,ABCDE1234F,fixed_deposit,Example Bank FD 1,INTEREST,2026-07-10,1750.00,FD-0001
Example Bank,ABCDE1234F,fixed_deposit,Example Bank FD 2,VALUATION,2026-07-10,52000.00,FD-0002
```

To track an FD by bank-reported balances, use `event_type=VALUATION` in the same CSV. Enter the statement date in `trade_date` and the balance in `amount`. The shared template includes optional columns for the reported principal, rate, opening date, maturity date, and projected maturity value. Each snapshot states its own terms. Import a corrected row to revise a snapshot on the same date.

Open a summary FD from **Holdings → Fixed/Gold** to see the reported balance, date, and snapshot history. The balance counts toward net worth. Invested capital, gain, and returns use holdings with transaction histories. An open summary FD is flagged when its reported maturity passes or its latest balance is at least 395 days old. Use distinct deposit names or receipt references when tracking separate summary and detailed FDs in the same account.

The [sample bank accounts CSV](examples/chavanni-shared-bank-sample.csv) contains seven synthetic rows. In Chavanni sample mode, preview and import the file through **Bank accounts → Upload FD summary** using **Chavanni Universal CSV**. The FD snapshot, detailed FD, and savings balances should be ₹52,350.40, ₹20,410.25, and ₹9,542.75 respectively. Previewing the same rows in another file should show seven duplicates.

If an entry, edit, or delete would leave a sale larger than the recorded holdings on that date, the app shows the shortfall and asks for confirmation. You can store it anyway and import the missing purchase later. Each open form uses an idempotency key, so retrying a save after a lost connection is safe.

**Corporate actions** are recorded on a holding: bonus, split/consolidation, demerger, merger (shares only), and ISIN change. **NPS** has a dedicated panel on Holdings; see [NPS](nps.md).

## Quality and Reconcile

- **Quality** collects everything that makes a figure estimated, unknown, or incomplete: missing or stale prices, unknown cost or purchase date, statement mismatches, unverified demat/folio links, damaged or stale statements, feed problems, and backup issues. Each item states how many items and how much value are affected and links to the fix.
- Figures share four quality states: `exact`, `estimated`, `unknown`, and `incomplete`. Unavailable values show `—`, never `₹0`. A statement value or date is never presented as a known cost or purchase date.
- **Reconcile** compares statement balances with the replayed ledger at the statement date. Rows show `match`, `mismatch`, or `can't compare` (for example two demats with different dates or missing purchases). Before any statements exist it shows a neutral "Nothing checked yet". A note appears when a broker marked as settling in a demat that isn't in Chavanni holds units that your only demat's statement may already include.

## Summary and look-through

- **Summary:** net worth, invested capital, unrealized P&L, **Portfolio TWR** against **Nifty 50 TRI** (shown as percentage points), **XIRR · your money**, asset/market-cap mix, and freshness notes. Proactive notes flag look-through coverage, regular-plan fee drag, tax-harvesting room, and lots approaching long-term treatment; snoozed notes reappear if the issue changes or grows.
- **Look-through:** combines direct shares with ETF/mutual-fund disclosures to show company exposure by ISIN, effective stock count (`1 / Σw²`), top-10 concentration, SEBI Feb-2026 pairwise fund overlap (`Σ min(wA, wB)`, hedged equity excluded), sector/market-cap splits, and a direct-vs-regular fee audit.
- Coverage includes only what a disclosure actually lists: base is shares, ETFs, and funds at market value; SGB, EPF, PPF, bonds, and other assets are excluded and listed as uncovered. Partial disclosure stays uncovered rather than being called cash or debt. Uncovered holdings are listed with a reason (`no_disclosure`, `disclosure_stale`, `not_equity`, `unknown_class`, `partial_disclosure`, `price_missing`, and so on).

## Tax

The **Tax** screen is per person and financial year, with three tabs:

- **Realized gains:** FIFO gains by section and rate (equity LTCG/STCG, specified funds, other assets) with grandfathering at 31 Jan 2018 and the 23 July 2024 rate split. Incomplete sales are listed separately with what is missing. The Schedule 112A CSV is downloadable from this tab.
- **Tax harvesting:** gain and loss options to discuss, with offsetting and exemption headroom. Restricted or unverified items say why. Nothing is written to the ledger until you record a sale.
- **Dividends & Interest:** dividend and interest income by the five Form ITR-2 periods, including EPF/PPF interest rules and years not yet covered by a checked form.

**Download tax pack** creates one zip for the selected PAN and FY: a printable `summary.html`, gains and Schedule 112A CSVs, income and dividend CSVs, sales left out, accounts/statements, rules, and tax totals. It downloads even when incomplete, and names missing items and unverified figures on the cover.

The screen permanently shows the rules-checked date and: *"Estimate, not tax advice. Rules checked against published sources on <date>. Not reviewed by a tax professional."* The estimate leaves out surcharge, cess, slab-dependent gains, loss carry-forward, and some other adjustments unless stated. Chavanni does not file returns, connect to brokers, or execute trades.

See [Tax rules](tax-rules.md) and [Tax examples](tax-examples.md).

## Settings

- **Family & PANs:** add or rename PANs, choose the primary PAN, manage account ownership, and link broker accounts to a demat or (per fund) to a folio, or mark them separate.
- **Sync & Backups:** per-feed schedules and enable/disable controls, staleness thresholds (see [Configuration](operations.md#configuration-configtoml) for `config.toml` precedence), per-holding price lookups, backup and restore, second backup folder (with optional encryption), encrypted full backup download, whether to keep original statements, and ignored instruments.
- **Security & Secrets:** passkeys, recovery key regeneration, active sessions, and encrypted secrets (saved CAS passwords).
- **Connected apps & AI:** create, pause, and revoke scoped Bearer tokens (default 365-day expiry, optional PAN limits) for REST and MCP clients, configure opt-in CAS auto-apply, and copy local stdio client configuration.
- **Extensions:** manage the built-in corporate-action proposer, bundled and custom broker recipes, and sandboxed WASM plugins.

**Appearance:** the Theme button in the top bar picks one of seven themes (Passbook, Graphite, Quartz, Glaze, Lime, Sodium, High contrast), and light, dark or system. The command palette has the same choices. The choice is kept in this browser; see [Design system](design-system.md#themes).
