# Design system

This is how Chavanni's screens are built. [Design language](design-language.md) says what the app should feel like and how it shows money; this page gives the parts it is built from and the rules for using them.

Every value comes from one scale and every control from one component. What those look like is up to the theme: there are seven, each with a light and a dark mode tuned on its own. The default, Passbook, is the original look: khadi paper, indigo ink, vermilion for action, square corners, serif figures.

To see everything in every state, run the dev server (`pnpm dev` in `frontend/`) and open `/design-system.html`. Pick a theme at the top; light and dark sit side by side.

## Tokens

Tokens come in three layers, under `frontend/src/styles`:

1. **Themes** (`themes/*.css`). Each file sets the same list of roles (`--cv-*`): colours for light and for dark, typefaces, corners, label style, lift. `passbook.css` explains every role, and a role another theme leaves out falls back to it.
2. **Scales** (`names.css`): what all themes share, so a layout never moves when the theme changes. Spacing, type sizes, line heights, motion, stacking.
3. **Names** (`names.css`): the roles as Tailwind classes. Tailwind's own palette and its type, radius and shadow scales are switched off, so a class outside the system doesn't build: `text-red-500`, `text-[13px]` and `rounded-lg` don't exist here.

Screens and components use only the third layer and never ask which theme is on.

### Colour

Colours are named by their job. Use the class, not the variable: `bg-surface`, `text-ink-muted`, `border-rule-strong`.

| Role | Use |
| --- | --- |
| `surface`, `surface-raised`, `surface-sunken`, `rail` | The page, cards and popups, table heads and wells, the side rail |
| `ink`, `ink-muted` | Text, and labels or secondary text |
| `rule`, `rule-strong` | Lines between things: table rules, card edges, dividers |
| `rule-control` | The edge of anything you type in or toggle: inputs, selects, checkboxes, switch tracks, secondary buttons. It keeps 3:1 against every surface, which `rule-strong` doesn't |
| `primary` (`-hover`, `-ink`, `-edge`) | The one filled button of a view |
| `accent` (`-hover`, `-ink`, `-soft`) | Links and a selected row. A theme may use a different colour here from its primary button |
| `indicator`, `focus`, `check` | The chosen tab's underline and progress, the keyboard focus ring, a ticked box or a switch that is on |
| `highlight` (`-soft`) | The second voice: grandfathered lots |
| `gain`, `loss` (`-soft`, `-ink`) | Up and down. Always paired with ▲ or ▼, never colour alone |
| `warning`, `error` (`-soft`, `-ink`) | Estimated or stale figures, and errors |
| `scrim` | Behind a dialog or the slide-over panel |
| `brand` (`-ink`, `-line`), `seal` | The sign-in screen's panel, and the brand mark |
| `chart-main`, `chart-compare` | Your own line, and what it is compared with |
| `chart-1` to `chart-6` | Parts of a whole, in this order |

Text on a filled colour uses that colour's `-ink`: `bg-primary text-primary-ink`, `bg-loss text-loss-ink`. White text on a fill fails contrast in dark mode, where the fills are light.

### Type

A theme names one face for words, one for titles and big figures, and one for codes (ISINs, PANs, folios). Passbook uses Inter, Source Serif 4 and IBM Plex Mono. Two weights only: `font-normal`, and `font-semibold`, whose real weight the theme sets.

| Class | Size / line | Use |
| --- | --- | --- |
| `text-5xl` | 48 / 56 | The net worth figure |
| `text-4xl` | 40 / 48 | Hero figure on phones |
| `text-3xl` | 32 / 40 | Large figures |
| `text-2xl` | 24 / 32 | A section's figure |
| `text-xl` | 20 / 28 | Page and dialog titles |
| `text-lg` | 16 / 24 | Card titles |
| `text-md` | 14 / 22 | Body text, large controls |
| `text-base` | 13 / 20 | Tables, buttons, form controls |
| `text-sm` | 12 / 18 | Secondary text, small buttons, field labels |
| `text-xs` | 11 / 16 | Badges, captions, field help |
| `text-2xs` | 10 / 14 | Capital labels |

The small-capitals label above a figure ("INVESTED CAPITAL") is the `cv-eyebrow` class.

Letter spacing has its own scale: `tracking-tight` and `tracking-snug` for serif display and headings, `tracking-caps` (0.08em) for small uppercase labels, and `tracking-label` (0.13em) for the wider-spaced labels that name a whole area, such as the hero's "NET WORTH". Line heights outside the type scale's pairs are `leading-none`, `leading-display` (1.15, for big serif headings) and Tailwind's usual steps.

Monospace has two classes. `font-mono-code` is for what a person copies: a PAN, an ISIN, a command. `font-mono-figure` is
for dates and amounts, which Quartz, Glaze, Lime and Sodium set in their text face.

### Space, corners, depth, motion, stacking

- **Spacing** is a 4px grid: `p-2` is 8px and `gap-3` is 12px. Half steps (`p-1.5`, 6px) are for tight controls only. In CSS, write `calc(var(--spacing) * 3)`. The top bar's height is `--spacing-header` (52px), so panels use `top-header` and `h-header`.
- **Corners** are named by what they round: `rounded-control` (buttons), `rounded-field`, `rounded-card`, `rounded-box`, `rounded-popup`, `rounded-item`, `rounded-badge`. The theme sets each one. `rounded-full` is only for dots and progress bars.
- **Depth:** the page is flat. Only things that float get a shadow: `shadow-raised` for a lifted card or panel, `shadow-overlay` for popups and dialogs. Rules drawn as inset shadows, which add no width, are tokens too: `shadow-ring` (a pressed segment), `shadow-mark` (the selected row's accent bar), `shadow-edge` (a sticky column's edge), and `shadow-thumb` for the switch knob.
- **Motion:** 120ms for hover and press, 160ms for small reveals, 220ms for panels (`--cv-duration-*`), with `ease-out`. Only opacity, transform, colour and borders animate. Numbers never animate. Under reduced motion everything is instant.
- **Motion presets** say what moves and take their timing from those tokens. Use one in place of `transition-*`, `duration-*` and `ease-*` classes:

  | Preset | Moves | Time | For |
  | --- | --- | --- | --- |
  | `motion-colors` | colour, background, border, outline, shadow | fast | hovers, selected states |
  | `motion-press` | colours plus `translate` | fast | buttons (the 1px press nudge) |
  | `motion-pop` | opacity, scale | fast | menus, popovers, list boxes |
  | `motion-enter` | opacity, translate | base | dialogs and sheets |
  | `motion-fade` | opacity | base | backdrops |
  | `motion-slide` | translate, scale | base | a switch thumb, an arrow nudge, a progress bar (`scale-x`) |
  | `motion-underline` | translate, width | base | the tab underline only |
- **Stacking** uses named layers, lowest first: sticky table cells, lifted content, the top bar and phone tab bar (`chrome`), the scrim, the slide-over panel, dialogs, popovers, then tooltips. Tailwind makes no `z-*` names from them, so write `z-(--z-dialog)`. A bare number like `z-50` is drift.

## Themes

A person picks a theme and, separately, light, dark or system. The choice is kept in the browser and applied before the first paint.

| Theme | Look | Drawn by |
| --- | --- | --- |
| Passbook | Paper and ink, serif titles. The default | Our components |
| Graphite | Plain greys, orange links, round corners. Designed by [ayush-that](https://github.com/ayush-that) in [shantanugoel/chavanni#205](https://github.com/shantanugoel/chavanni/pull/205) | Our components |
| High contrast | The strongest text and edges | Our components |
| Quartz, Glaze, Lime, Sodium | The four systems from [design.how](https://design.how) | Each system's own components |

The last four aren't recolours. Their buttons, fields, menus and dialogs are the published components, in `frontend/src/systems`, with their own structure, spacing, icons and type. A screen still writes `<Button variant="primary">`; when the theme has a kit, that call draws the system's button.

- `systems/kit.tsx` maps our component props to a system's parts. Each `systems/<name>/kit.tsx` says only where that system differs.
- `systems/<name>/icons.tsx` gives the system's own icon for each icon we use. Import icons from `components/ui/icons`, never from a package.
- `systems/<name>/app.css` covers what isn't a component: page titles, ledger tables, the side rail. It uses only that system's tokens.
- The other files in those folders are copied by `scripts/vendor-systems.py`. Don't edit them by hand.
- A kit loads only when its theme is chosen, from the same server as the rest of the app. If the download fails, the theme in use stays, and the Theme button and the picker say which one couldn't be loaded. If the saved theme fails when the app opens, the app uses Passbook and tries the saved one again on the next visit.
- Changing to or from a kit rebuilds the controls on the page. When the change isn't the person's own choice (a slow download, or another browser tab), it waits for the next visit if something was typed on the page (`theme/store.ts`).

### Adding a theme

1. Copy `styles/themes/passbook.css` to a new file, change `[data-look="…"]` to the new id, drop `:root`, and set the roles for light and dark. Write colours as hex or `rgba()`: the picker's previews are drawn from this file alone.
2. Import it in `styles/theme.css`, and add its id, name and a few words to `THEMES` in `theme/themes.ts`. The picker, the command palette and the gallery read that list.
3. Look at the gallery and at a holdings page, light and dark, on a desktop and a phone.

That is all a theme needs if our components suit it. To use a system's own components, also add it to `scripts/vendor-systems.py`, write its `kit.tsx`, `icons.tsx` and `app.css`, and add a loader in `systems/index.ts`. Credit the source in `THIRD_PARTY_NOTICES.md`.

## Components

Screens are built from `frontend/src/components/ui` (import from `components/ui`). Each one sits on a [Base UI](https://base-ui.com) part, which handles focus, keyboard use and the screen-reader wiring. A hand-styled `<button>`, `<input>` or `<select>` in a screen is drift.

| Component | Use it for | Don't use it for |
| --- | --- | --- |
| `Button` | An action. `primary` for the one main action of a view; `secondary` for the rest; `ghost` in toolbars, table rows and card headers; `ghost-danger` for a row or toolbar button that deletes, quiet until hovered; `danger` for the step that deletes; `danger-quiet` for the button that opens that step; `link` for an action that reads like a link ("Review sales →"). Sizes `sm` (28px), `md` (32px), `lg` (40px). `loading` shows a spinner and ignores presses. A `secondary` button with `aria-pressed` is a toggle and looks pressed when on (Privacy). | Going to another screen, which is a link |
| `IconButton` | An action shown only as an icon. `label` is required: it is the accessible name and the tooltip. | Anything a person needs words to understand |
| `Tabs` | Views of the same page: Positions, Open lots, Ledger events. In Passbook the chosen view is ink with a vermilion underline. Arrow keys move between views. | Filtering a list (use `SegmentedControl`) |
| `SegmentedControl` | One choice from a few that filters or reshapes what's shown: All, In profit, In loss; 1M, 6M, 1Y. The choice is a raised sheet, not a colour. | Actions, or more than about six choices (use `Select`) |
| `Field` + `Input`, `Textarea` | Any text entry. `Field` gives the visible label, the help line and the error, wired for screen readers. `mono` for codes. `icon` puts an icon inside the box at the start (a search magnifier); `end` puts a clear button or key hint at the end. | Placeholder text in place of a label |
| `Select` | One choice from a list: financial year, scope, account. `appearance="plain"` for a choice in a bar or sentence. `placeholder` shows while the value is `""`, unless one option really has the value `""`. `mono` for codes such as a PAN. | Two or three options that fit on screen (use `SegmentedControl`) |
| `NativeSelect` | The browser's own select in the system's look, for required form fields (an empty first option blocks submit) and pickers inside table rows. `fullWidth={false}` sizes it to its longest option. `mono` for codes. Phones open their native picker. | A choice outside a form, where `Select` reads better |
| `Switch` | A setting that takes effect at once. | A choice that is saved with a form (use `Checkbox`) |
| `Checkbox` | Picking items, or agreeing to a statement, saved with a form. | |
| `Badge` | A short status or code beside a value: Locked, Regular, s.112A, Not verified. `soft` for statuses, `outline` and `mono` for codes in capitals, `code` for names in their own case (a file's column headers), `caps` for a spaced-capitals tag such as "GETTING STARTED". | Anything clickable |
| `Callout` | A note about the whole view: missing costs, a stale feed, a failed import. The fix goes in `action`. | A note about one figure (use `QualityBadge` or `Popover`) |
| `Card` | A sheet that holds one topic. `as` picks the element (`section`, `form`). Give it padding and layout classes; the theme draws its edge, and in some themes a second box inside. | Nesting a card inside a card |
| `Tooltip` | Naming what an icon does. Opens on hover and keyboard focus. | Anything a person must read to finish a task |
| `Popover` | An explanation beside a figure, or a small form. Opens on click, tap and keyboard, and on hover with `openOnHover`. | |
| `Menu` | Several actions behind one button. | The main action of a view |
| `Dialog`, `ConfirmDialog` | A task that needs a person's full attention. `ConfirmDialog` asks before a step that's hard to undo; focus starts on Cancel. | Messages that need no answer |

Components take `className` for layout only: width, margin, position. Type, colour and padding come from the component's options; when a screen needs a look a component doesn't offer, add the option to the component. `cx` merges classes with tailwind-merge, so a later `w-32` replaces a component's `w-full` without `!important`.

Money still goes through `Money` and `ReturnBadge`, PANs through `PanText`, and data quality through `QualityBadge`, as [Design language](design-language.md) says.

## Rules for a screen

1. **One primary button per view.** If two actions compete, the less common one is `secondary`. Its colour is for action, so tabs and filters in our own themes don't use it as a fill.
2. **Every control has a visible label.** A placeholder isn't a label.
3. **Errors say what to do**, under the control that caused them.
4. **Colour never works alone.** Gains and losses carry ▲ and ▼; callouts carry an icon.
5. **Tap targets are at least 28px** on phones (`sm` buttons and up).
6. **Use the scale.** If a value you need isn't on it, add a role to every theme, with a reason in `passbook.css`, rather than an arbitrary class.
