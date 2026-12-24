import { ArrowUpRight, Download, MoreHorizontal, Pencil, Plus, Trash2, Upload } from "../components/ui/icons";
import { useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  ConfirmDialog,
  Dialog,
  Field,
  IconButton,
  Input,
  Menu,
  Popover,
  SegmentedControl,
  Select,
  Switch,
  Tabs,
  Tooltip,
  TooltipProvider,
} from "../components/ui";
import { setTheme, useTheme } from "../theme/store";
import { THEMES } from "../theme/themes";

const colorRoles: Array<[string, string]> = [
  ["surface", "Page"],
  ["rail", "Side rail"],
  ["surface-raised", "Cards, popups"],
  ["surface-sunken", "Table heads, wells"],
  ["surface-hover", "Row under the pointer"],
  ["surface-track", "Groove of a control"],
  ["ink", "Text"],
  ["ink-muted", "Labels, secondary text"],
  ["rule", "Lines"],
  ["rule-strong", "Popup edges, totals"],
  ["rule-control", "Field and tick box edges"],
  ["primary", "The one main button"],
  ["accent", "Links, selection"],
  ["accent-soft", "Selected row"],
  ["indicator", "Chosen tab, progress"],
  ["focus", "Keyboard focus"],
  ["check", "Ticked, switched on"],
  ["highlight", "Second voice"],
  ["gain", "Gain ▲"],
  ["loss", "Loss ▼"],
  ["warning", "Stale, estimated"],
  ["error", "Errors"],
  ["chart-main", "Your line"],
  ["chart-compare", "Compared with"],
  ["brand", "Sign-in panel"],
];

const typeSteps: Array<[string, string, string]> = [
  ["text-5xl", "48", "Net worth figure"],
  ["text-4xl", "40", "Hero figure on phones"],
  ["text-3xl", "32", "Big figures"],
  ["text-2xl", "24", "Section figure"],
  ["text-xl", "20", "Page title"],
  ["text-lg", "16", "Card title"],
  ["text-md", "14", "Body, form controls (lg)"],
  ["text-base", "13", "Tables, buttons, controls"],
  ["text-sm", "12", "Secondary text, small buttons"],
  ["text-xs", "11", "Badges, captions"],
  ["text-2xs", "10", "Capital labels"],
];

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-rule pt-6">
      <div>
        <h2 className="text-xl text-ink">{title}</h2>
        {note && <p className="mt-0.5 max-w-2xl text-sm text-ink-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="cv-eyebrow w-24 shrink-0">{label}</span>
      {children}
    </div>
  );
}

function Panel() {
  const [tab, setTab] = useState<"positions" | "lots" | "events">("positions");
  const [filter, setFilter] = useState<"all" | "profit" | "loss" | "regular">("all");
  const [period, setPeriod] = useState<"1m" | "6m" | "1y" | "3y" | "all">("1y");
  const [fy, setFy] = useState("2026");
  const [scope, setScope] = useState("family");
  const [on, setOn] = useState(true);
  const [check, setCheck] = useState(true);
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);

  return (
    <div className="space-y-8 p-6">
      <Section title="Colour roles" note="Name a colour by its job, never by its hue. Each theme sets its own values.">
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {colorRoles.map(([name, use]) => (
            <div key={name} className="space-y-1">
              <div className="h-10 rounded-box border border-rule" style={{ background: `var(--cv-${name})` }} />
              <div className="font-mono text-2xs text-ink">{name}</div>
              <div className="text-2xs text-ink-muted">{use}</div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type" note="The theme sets one face for words, one for titles and figures, and one for codes.">
        <div className="space-y-1.5">
          {typeSteps.map(([cls, px, use]) => (
            <div key={cls} className="flex items-baseline gap-3">
              <span className="w-20 shrink-0 font-mono text-2xs text-ink-muted">
                {cls.replace("text-", "")} · {px}
              </span>
              <span className={`${cls} ${Number(px) >= 20 ? "font-display" : ""} truncate text-ink`}>
                {Number(px) >= 24 ? "₹4,54,90,523" : use}
              </span>
            </div>
          ))}
          <div className="cv-eyebrow pt-2">Invested capital · cv-eyebrow</div>
        </div>
      </Section>

      <Section title="Button" note="One primary per view. Secondary for the rest, ghost in toolbars and rows.">
        <Row label="Variants">
          <Button variant="primary" icon={<Upload />}>Import statements</Button>
          <Button variant="secondary" icon={<Download />}>Export CSV</Button>
          <Button variant="ghost">Show as table</Button>
          <Button variant="danger" icon={<Trash2 />}>Delete</Button>
          <Button variant="danger-quiet">Remove…</Button>
          <Button variant="link" iconEnd={<ArrowUpRight />}>Open Overlap Matrix</Button>
        </Row>
        <Row label="Sizes">
          <Button variant="primary" size="sm">Small</Button>
          <Button variant="primary">Medium</Button>
          <Button variant="primary" size="lg">Large</Button>
          <Button size="sm">Small</Button>
          <Button>Medium</Button>
          <Button size="lg">Large</Button>
        </Row>
        <Row label="States">
          <Button variant="primary" disabled>Disabled</Button>
          <Button variant="primary" loading>Saving</Button>
          <Button disabled>Disabled</Button>
          <Button loading>Syncing</Button>
        </Row>
        <Row label="Icon only">
          <IconButton label="Edit"><Pencil /></IconButton>
          <IconButton label="Add" variant="secondary"><Plus /></IconButton>
          <IconButton label="Delete" variant="danger-quiet"><Trash2 /></IconButton>
          <IconButton label="More" size="sm"><MoreHorizontal /></IconButton>
          <IconButton label="Busy" loading><Pencil /></IconButton>
        </Row>
      </Section>

      <Section title="Tabs and segmented control" note="Tabs change the view of a page. A segmented control filters or reshapes it.">
        <Tabs
          label="Holdings views"
          value={tab}
          onValueChange={setTab}
          items={[
            { value: "positions", label: "Positions", count: 28 },
            { value: "lots", label: "Open lots", count: 106 },
            { value: "events", label: "Ledger events", count: 129 },
          ]}
        />
        <div className="flex flex-wrap gap-3">
          <SegmentedControl
            label="Show holdings"
            value={filter}
            onValueChange={setFilter}
            items={[
              { value: "all", label: "All" },
              { value: "profit", label: "In profit" },
              { value: "loss", label: "In loss" },
              { value: "regular", label: "Regular plans" },
            ]}
          />
          <SegmentedControl
            label="Period"
            size="sm"
            value={period}
            onValueChange={setPeriod}
            items={[
              { value: "1m", label: "1M" },
              { value: "6m", label: "6M" },
              { value: "1y", label: "1Y" },
              { value: "3y", label: "3Y" },
              { value: "all", label: "All", disabled: true },
            ]}
          />
        </div>
      </Section>

      <Section title="Fields" note="Every control has a visible label. Errors say what to do.">
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label="Folio number" description="As printed on the statement.">
            <Input mono placeholder="12345678/90" />
          </Field>
          <Field label="Units" error="Enter a number above zero.">
            <Input defaultValue="-4" inputMode="decimal" />
          </Field>
          <Field label="Note" optional>
            <Input placeholder="Why this entry exists" />
          </Field>
          <Field label="ISIN" disabled>
            <Input mono defaultValue="INF879O01027" />
          </Field>
          <Field label="Financial year">
            <Select
              value={fy}
              onValueChange={setFy}
              options={[2026, 2025, 2024].map((year) => ({
                value: String(year),
                label: `FY ${year}-${(year + 1) % 100} (Apr–Mar)`,
              }))}
            />
          </Field>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-ink">Scope, plain</span>
            <Select
              label="Scope"
              appearance="plain"
              value={scope}
              onValueChange={setScope}
              options={[
                { value: "family", label: "Family (All PANs)" },
                { value: "aarav", label: "Aarav (Primary)", hint: "••••••234F" },
                { value: "meera", label: "Meera (Spouse)", hint: "••••••678K" },
              ]}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-6 pt-2">
          <Switch checked={on} onCheckedChange={setOn} label="Download NPS NAVs automatically" description="Once a day, from Protean eGov." />
          <Switch checked={false} onCheckedChange={() => {}} label="Disabled" disabled />
          <Checkbox checked={check} onCheckedChange={setCheck} label="Include zero-balance folios" />
          <Checkbox checked={false} indeterminate onCheckedChange={() => {}} label="Some selected" />
        </div>
      </Section>

      <Section title="Badges" note="Short labels beside a value. Soft for statuses, outline for codes and quieter notes.">
        <Row label="Soft">
          <Badge>Tier I</Badge>
          <Badge tone="accent">Recommended</Badge>
          <Badge tone="gain">Verified</Badge>
          <Badge tone="loss">Loss</Badge>
          <Badge tone="warning">Not verified</Badge>
          <Badge tone="highlight">2018 Grandfathered</Badge>
          <Badge tone="error">Conflict</Badge>
        </Row>
        <Row label="Outline">
          <Badge variant="outline" mono>s.112A</Badge>
          <Badge variant="outline" tone="warning" mono>Cost unknown</Badge>
          <Badge variant="outline" tone="gain">Locked</Badge>
        </Row>
      </Section>

      <Section title="Callouts" note="A note about the whole view, with the fix on the right.">
        <div className="max-w-3xl space-y-2">
          <Callout tone="warning" action={<Button size="sm">Review sales</Button>}>
            2 items · ₹2.14 L: cost unknown, purchase date unknown. Left out of this estimate until fixed.
          </Callout>
          <Callout tone="error" title="The import could not be read">The PDF password was not accepted.</Callout>
          <Callout tone="success">Statement matches the ledger.</Callout>
          <Callout>Feeds are off with sample data.</Callout>
        </div>
      </Section>

      <Section title="Overlays" note="Tooltips name an icon. Popovers explain. Menus hold actions. Dialogs take the whole screen's attention.">
        <TooltipProvider>
          <div className="flex flex-wrap gap-3">
            <Tooltip content="Mask every amount (P)">
              <IconButton label="Privacy" variant="secondary"><Pencil /></IconButton>
            </Tooltip>
            <Popover
              openOnHover
              title="Cost unknown"
              trigger={<Button variant="ghost" size="sm">Why is this estimated?</Button>}
            >
              The statement listed units and value but not what was paid or when. Enter the cost to include
              this sale.
            </Popover>
            <Menu
              trigger={<Button icon={<MoreHorizontal />}>More</Button>}
              items={[
                { label: "Edit", icon: <Pencil />, onSelect: () => {} },
                { label: "Export CSV", icon: <Download />, onSelect: () => {} },
                { label: "Delete", icon: <Trash2 />, onSelect: () => setConfirm(true), danger: true },
              ]}
            />
            <Button onClick={() => setDialog(true)}>Open dialog</Button>
            <Button variant="danger-quiet" onClick={() => setConfirm(true)}>Delete import…</Button>
          </div>
        </TooltipProvider>
        <Dialog
          open={dialog}
          onOpenChange={setDialog}
          title="Add a family member"
          description="Each PAN gets its own tax worksheet."
          footer={
            <>
              <Button onClick={() => setDialog(false)}>Cancel</Button>
              <Button variant="primary" onClick={() => setDialog(false)}>Add member</Button>
            </>
          }
        >
          <div className="grid gap-3">
            <Field label="Name"><Input placeholder="Meera" /></Field>
            <Field label="PAN"><Input mono placeholder="ABCDE1234F" /></Field>
          </div>
        </Dialog>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          tone="danger"
          title="Delete this import?"
          description="Its 42 transactions leave the ledger. You can import the file again later."
          confirmLabel="Delete import"
          onConfirm={() => setConfirm(false)}
        />
      </Section>

      <Section title="Card">
        <Card className="max-w-md p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-md font-semibold">Asset Mix</h3>
              <p className="text-sm text-ink-muted">Across 6 asset classes</p>
            </div>
            <Button variant="ghost" size="sm">Show as table</Button>
          </div>
          <p className="mt-3 text-base text-ink-muted">A sheet on the page. The theme sets its corner, its edge and whether it lifts.</p>
        </Card>
      </Section>
    </div>
  );
}

/** One theme at a time, light and dark side by side, so every change is seen in both at once. */
export function Gallery() {
  const { theme, kit } = useTheme();
  const scope = kit?.scope ?? "";
  return (
    <div className="min-h-screen bg-surface text-ink">
      <header className="sticky top-0 z-(--z-chrome) space-y-2 border-b border-rule bg-surface px-6 py-4">
        <h1 className="text-2xl">Chavanni design system</h1>
        <p className="text-sm text-ink-muted">Components from src/components/ui, on Base UI. Light on the left, dark on the right.</p>
        <SegmentedControl
          label="Theme"
          value={theme}
          onValueChange={setTheme}
          items={THEMES.map((t) => ({ value: t.id, label: t.name }))}
        />
      </header>
      <div className="grid xl:grid-cols-2">
        <div data-look={theme} data-theme="light" className={`bg-surface ${scope}`}>
          <Panel />
        </div>
        <div data-look={theme} data-theme="dark" className={`bg-surface ${scope}`}>
          <Panel />
        </div>
      </div>
    </div>
  );
}
