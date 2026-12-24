# Design language

Chavanni is a modern Indian passbook: khadi paper, indigo ink, vermilion and marigold accents, serif figures, square corners, and ruled ledger tables. It should read like a financial document, not a SaaS dashboard.

## Principles

1. **Numbers first.** Every screen leads with exact, aligned, clearly labelled figures.
2. **Scope is always visible.** The active Family/PAN, asset bucket, and period stay anchored in the top bar.
3. **Review before commit.** Statement imports show `+ New`, `= Duplicate`, and `! Conflict` counts before writing.
4. **Never rely on colour alone.** Gains, losses, and reconciliation states pair colour with `▲`, `▼`, or explicit labels.
5. **Private by default.** `P` masks every rupee amount with fixed-width `₹ •••••` placeholders (not CSS blur, which leaks digit count). PANs are always `••••••XXXX` (`<PanText>` in `lib/pan.ts`), with an eye button to reveal one PAN; privacy mode hides all. Pickers show only label and masked PAN. NPS PRANs are masked by account kind; labels never show a raw PRAN. Tier I holdings carry a visible **Locked** label.
6. **Plain words.** Say it once where it changes a decision. Labels are sentence-case, direct, action-oriented (`Commit`, `Export Schedule 112A CSV`). One visible caveat per screen; full legal detail stays in the metric's explanation or a disclosure.

## Tokens and typography

Chavanni has seven built-in themes ([Design system](design-system.md#themes)). This table is the default one, Passbook. Its tokens live in `frontend/src/styles/themes/passbook.css` as `--cv-*` CSS custom properties and are read by ECharts through `frontend/src/charts/theme.ts`. Light ("Khadi Paper & Indigo Ink") and dark ("Night Passbook") are tuned independently, with `system` as the default.

| Role | Light | Dark | Use |
| --- | --- | --- | --- |
| `--cv-surface` / `--cv-rail` | `#f3ead8` / `#efe4cf` | `#10131c` / `#131724` | Page background and left catalogue rail |
| `--cv-surface-raised` / `--cv-surface-sunken` | `#f8f2e4` / `#eadfc8` | `#171c2a` / `#0d1018` | Sheets, table headers, sunken bands |
| `--cv-ink` / `--cv-ink-muted` | `#1b2748` / `#6a6254` | `#ece6d8` / `#9a9586` | Indigo ink and muted labels |
| `--cv-rule` / `--cv-rule-strong` | `#d3c3a5` / `#b3a07e` | `#2b3245` / `#3e475c` | Ledger rules and borders |
| `--cv-accent` / `--cv-highlight` | `#a83424` / `#94600c` | `#e0836c` / `#dfa74b` | Actions/focus and second voice |
| `--cv-gain` / `--cv-loss` | `#1f5d43` / `#a83424` | `#64c99a` / `#e0836c` | Positive/negative deltas (always with `▲`/`▼`) |
| `--cv-warning` / `--cv-error` | `#94600c` / `#a83424` | `#e0aa50` / `#f08d7f` | Stale labels, conflicts, validation errors |

- **Chart palette:** `--cv-chart-1` … `--cv-chart-6` and `--cv-chart-area-from`/`--cv-chart-area-to` in each theme's file, tuned for both surfaces.
- **Fonts (self-hosted, no CDN):** `@fontsource/inter` (labels/body), `@fontsource/source-serif-4` (figures, headings, `¼` mark), and `@fontsource/ibm-plex-mono` (metadata, ISINs, folios, PANs, keys), weights 400 and 600 only.
- **Corners and motion:** `.cv-card` uses a 2 px radius, 1 px rule, no shadow. Transitions are 110–200 ms ease-out and disabled under `prefers-reduced-motion`; numbers never animate.

## Numbers and money

All figures render through `<Money>` and `<ReturnBadge>` (`frontend/src/components/money/Money.tsx`):

| Case | Format |
| --- | --- |
| INR in tables/detail | Indian grouping (`₹4,21,38,560`); whole rupees in dense tables, exact figures in detail and exports |
| INR in summaries/axes | Compact `₹1.25 L`, `₹4.21 Cr` |
| Change | `▲ +₹12,430 (+2.4%)` / `▼ −₹12,430 (−2.4%)` with true minus `−` |
| Returns | Always labelled `Portfolio TWR · portfolio` / `Your Money (XIRR)` to one decimal place (`p.a.` when annualised) |
| Unavailable | `—`, never `₹0` |
| Bonus-stripping adjustment | Shown separately from paid cost/invested with the "Not verified" note; tax cost includes it, paid cost stays what was paid |
| Privacy mode | Fixed-width `₹ •••••`; percentages stay visible |

Data quality uses one shared `<QualityBadge>` (`components/common/QualityBadge.tsx`) reading the API's `quality` object from `core/ledger/quality.py` (`exact`, `estimated`, `unknown`, `incomplete`). It names the reason in plain words, says how many items and how much value are affected (or that the amount is unknown), and links to the screen that fixes it. Keyboard focus, hover, and touch open the explanation. Exact figures show no badge; unknown values render as `—`. Never present a statement value or date as a known cost or purchase date.

Feed freshness reads `Prices as of 16 Dec · Last checked 23:30` (IST; time alone when today) and follows the data date, not run time.

## Layout and navigation

```mermaid
flowchart LR
  rail["Left rail: Portfolio, Operations, Tax & System"] --- main["Top scope bar + ledger area"] --- panel["Slide-over/docked panel: detail or manual entry"]
```

- **Left rail (`AppShell.tsx`):** **Portfolio** — Summary, Holdings, Quality, Look-through; **Operations** — Inbox, Reconcile; **Tax & System** — Tax, Settings. Plain-text counts sit beside Quality, Inbox, and Reconcile where relevant. No desktop icons; the ¼ coin seal and serif wordmark head the rail.
- **Scope bar:** anchored on Summary, Holdings, Quality, Look-through, Tax, and Reconcile (`Family` or a PAN, plus bucket `All`, `MFs`, `Stocks`, `ETFs`, `NPS`, `Fixed/Gold`), alongside privacy, theme, command palette, shortcuts help, and sign-out.
- **Detail panel (`RightPanel.tsx`):** from 1500 px it docks beside the table non-modally (focus stays on the page, Esc closes and returns focus). Below 1500 px it is a modal slide-over that traps focus. It is deep-linked by URL hash (`#holdings?instrument=<id>`). Manual saves show a banner naming the account saved to.
- **Keyboard:** `⌘/Ctrl+K` command palette, `P` privacy, `/` filters the active table, `?` shortcut reference, `Esc` closes drawers/dialogs, and `g` + `o/h/d/t/i/r/l/s` jumps to Summary, Holdings, Quality, Tax, Inbox, Reconcile, Look-through, Settings.

## Components, states and copy

- **Primitives (`frontend/src/components/`):** `LedgerTable` (TanStack Table 8 with sticky header/first column, sorting, `/` filtering, double-ruled totals; phone cards use the same filtered rows), `LedgerChart` (ECharts 6), `CommandPalette`, `InfoTip`, and `ToggleSwitch`. Quality states are dotted-underlined mono labels, not boxed pills.
- **Loading and errors:** skeleton cards while loading; errors inline beside their cause, with a top banner for app-wide/sync faults. An unreachable server shows "Chavanni can't be reached" with Try again. A failed refresh keeps the last figures with a note and clears when loading succeeds; it hides stale figures when scope changes so they never sit under another person's name. A failed save with a save key says the entry may already be saved and retrying is safe.
- **Empty and first-run states:** every empty screen says what will appear and what to do next; neutral states such as Reconcile's "Nothing checked yet" never look green or passed. An empty install offers **Import statements** (recommended, with detailed CAS steps) or **Explore with sample data**, which shows a permanent **Sample data** banner with **Leave** on every page.
- **Tax footer:** the Tax screen and exports carry the persistent footer from `rules_disclaimer`: *"Estimate, not tax advice. Rules checked against published sources on <date>. Not reviewed by a tax professional."* The date comes from `RULES_CHECKED_ON`, never from the frontend.
- **Accessibility:** desktop-first for Linux browsers at 1280 px+, responsive bottom navigation and `More` sheet on phones, WCAG 2.2 AA contrast, visible 2 px `--cv-accent` focus rings, and masked values announced as "amount hidden".
