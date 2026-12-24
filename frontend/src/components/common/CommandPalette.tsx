import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import {
  Activity,
  ArrowLeftRight,
  Eye,
  FileSpreadsheet,
  Inbox,
  Keyboard,
  Layers,
  LayoutDashboard,
  Palette,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SunMoon,
  Users,
  X,
} from "../ui/icons";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { panOptionLabel } from "../../lib/pan";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import type { components } from "../../api/schema";
import type { NavTab, PanOption } from "../shell/AppShell";
import { setTheme, setThemeMode, useTheme } from "../../theme/store";
import { MODES, THEMES } from "../../theme/themes";
import { IconButton } from "../ui";
import { cx } from "../ui/cx";

type HoldingDto = components["schemas"]["HoldingDto"];
type InstrumentSearchDto = components["schemas"]["InstrumentSearchDto"];

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  pans: PanOption[];
  selectedPan: string;
  privacy: boolean;
  holdings: HoldingDto[];
  onNavigate: (tab: NavTab, extra?: { instrumentId?: number }) => void;
  onSelectPan: (pan: string) => void;
  onOpenManual: () => void;
  onSyncAll: () => void;
  onTogglePrivacy: () => void;
  sampleMode?: boolean;
}

interface PaletteItem {
  id: string;
  section: string;
  label: string;
  sub?: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

const SHORTCUTS_LIST: Array<{ keys: string[]; label: string }> = [
  { keys: ["⌘ / Ctrl", "K"], label: "Open quick jump & command palette" },
  { keys: ["P"], label: "Toggle privacy masking (hide all ₹ amounts)" },
  { keys: ["/"], label: "Focus filter input in active ledger table" },
  { keys: ["?"], label: "Show or hide keyboard shortcuts" },
  { keys: ["Esc"], label: "Close active drawer or dialog" },
  { keys: ["g", "o"], label: "Go to Summary" },
  { keys: ["g", "h"], label: "Go to Holdings" },
  { keys: ["g", "d"], label: "Go to Quality" },
  { keys: ["g", "t"], label: "Go to Tax" },
  { keys: ["g", "i"], label: "Go to Inbox" },
  { keys: ["g", "r"], label: "Go to Reconcile" },
  { keys: ["g", "l"], label: "Go to Look-through" },
  { keys: ["g", "s"], label: "Go to Settings" },
];

// The shells are Base UI dialogs (portal, scrim, modal focus containment, Escape and a press
// outside), styled like the design system's Dialog in components/ui/Overlay.tsx.
const backdropClass =
  "fixed inset-0 z-(--z-dialog) bg-scrim motion-fade " +
  "data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none";

const popupClass =
  "w-full rounded-popup border border-rule-strong bg-surface-raised shadow-overlay overflow-hidden outline-none " +
  "motion-enter data-starting-style:opacity-0 data-starting-style:translate-y-2 " +
  "data-ending-style:opacity-0 motion-reduce:transition-none";

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  shortcutsOpen,
  onCloseShortcuts,
  pans,
  selectedPan,
  privacy,
  holdings,
  onNavigate,
  onSelectPan,
  onOpenManual,
  onSyncAll,
  onTogglePrivacy,
  sampleMode = false,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteHits, setRemoteHits] = useState<InstrumentSearchDto[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const shortcutsRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(open, paletteRef, onClose, { initialFocusRef: inputRef, priority: 1 });
  useFocusTrap(shortcutsOpen, shortcutsRef, onCloseShortcuts, { priority: 1 });

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setRemoteHits([]);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setRemoteHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/instruments/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const rows = (await res.json()) as InstrumentSearchDto[];
          setRemoteHits(rows.slice(0, 6));
        }
      } catch {
        // ignore transient search errors
      }
    }, 160);
    return () => clearTimeout(timer);
  }, [open, query]);

  const { theme, mode, kit } = useTheme();
  const boxClass = kit ? cx("w-full", kit.surface.dialog) : popupClass;
  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const all: PaletteItem[] = [
      {
        id: "nav-overview",
        section: "Navigate",
        label: "Summary",
        sub: "Net worth, returns & margin notes",
        shortcut: "g o",
        icon: LayoutDashboard,
        onSelect: () => onNavigate("overview"),
      },
      {
        id: "nav-holdings",
        section: "Navigate",
        label: "Holdings & Ledger",
        sub: "Positions, FIFO lots & transactions",
        shortcut: "g h",
        icon: Layers,
        onSelect: () => onNavigate("holdings"),
      },
      {
        id: "nav-health",
        section: "Navigate",
        label: "Quality",
        sub: "Completeness, what to fix first, sources, feeds & backups",
        shortcut: "g d",
        icon: Activity,
        onSelect: () => onNavigate("health"),
      },
      {
        id: "nav-tax",
        section: "Navigate",
        label: "Tax",
        sub: "Schedule 112A, harvesting, dividends & interest",
        shortcut: "g t",
        icon: FileSpreadsheet,
        onSelect: () => onNavigate("tax"),
      },
      {
        id: "nav-inbox",
        section: "Navigate",
        label: "Inbox",
        sub: "Upload CAS PDFs, Zerodha, CDSL & sync jobs",
        shortcut: "g i",
        icon: Inbox,
        onSelect: () => onNavigate("inbox"),
      },
      {
        id: "nav-reconcile",
        section: "Navigate",
        label: "Reconcile",
        sub: "Compare statements vs computed ledger",
        shortcut: "g r",
        icon: ArrowLeftRight,
        onSelect: () => onNavigate("reconcile"),
      },
      {
        id: "nav-overlap",
        section: "Navigate",
        label: "Look-through",
        sub: "Exposure, SEBI overlap & plan audit",
        shortcut: "g l",
        icon: PieChart,
        onSelect: () => onNavigate("overlap"),
      },
      {
        id: "nav-settings",
        section: "Navigate",
        label: "Settings",
        sub: "Family PANs, backups, passkeys & MCP agents",
        shortcut: "g s",
        icon: Settings,
        onSelect: () => onNavigate("settings"),
      },
      {
        id: "act-manual",
        section: "Actions",
        label: "Add manual transaction or asset",
        sub: "Record a buy, sell, dividend, EPF/PPF contribution",
        icon: Plus,
        onSelect: onOpenManual,
      },
      ...(sampleMode
        ? []
        : [
            {
              id: "act-sync",
              section: "Actions",
              label: "Sync feeds",
              sub: "Refresh AMFI NAVs, NSE Bhavcopy & Nifty 50 TRI",
              icon: RefreshCw,
              onSelect: onSyncAll,
            },
          ]),
      {
        id: "act-privacy",
        section: "Actions",
        label: privacy ? "Disable privacy masking" : "Enable privacy masking",
        sub: "Hide or reveal ₹ rupee values across the app",
        shortcut: "P",
        icon: Eye,
        onSelect: onTogglePrivacy,
      },
      ...THEMES.map((t) => ({
        id: `theme-${t.id}`,
        section: "Theme",
        label: `Theme: ${t.name}`,
        sub: t.id === theme ? "Currently active" : t.description,
        icon: Palette,
        onSelect: () => setTheme(t.id),
      })),
      ...MODES.map((m) => ({
        id: `mode-${m.value}`,
        section: "Theme",
        label: m.value === "system" ? "Light or dark: follow the system" : `Light or dark: ${m.label}`,
        sub: m.value === mode ? "Currently active" : undefined,
        icon: SunMoon,
        onSelect: () => setThemeMode(m.value),
      })),
      {
        id: "pan-family",
        section: "Switch PAN Scope",
        label: "Family (All PANs)",
        sub: selectedPan === "" ? "Currently active" : "View combined household",
        icon: Users,
        onSelect: () => onSelectPan(""),
      },
      ...pans.map((p) => ({
        id: `pan-${p.pan_id}`,
        section: "Switch PAN Scope",
        label: panOptionLabel(p),
        sub: selectedPan === p.pan_id ? "Currently active" : "Scope all views to this PAN",
        icon: Users,
        onSelect: () => onSelectPan(p.pan_id),
      })),
    ];

    const holdingMap = new Map<number, HoldingDto>();
    for (const h of holdings) holdingMap.set(h.instrument_id, h);

    const holdingItems: PaletteItem[] = holdings.map((h) => ({
      id: `hold-${h.instrument_id}`,
      section: "Holdings",
      label: h.name,
      sub: `${h.isin || h.ticker || h.kind.toUpperCase()} · Click to inspect lots`,
      icon: Layers,
      onSelect: () => onNavigate("holdings", { instrumentId: h.instrument_id }),
    }));

    const remoteItems: PaletteItem[] = remoteHits
      .filter((r) => !holdingMap.has(r.id))
      .map((r) => ({
        id: `cat-${r.id}`,
        section: "Catalog",
        label: r.name,
        sub: `${r.kind.toUpperCase()} · ${r.isin || r.ticker || "Catalog"} (open Holdings)`,
        icon: Search,
        onSelect: () => onNavigate("holdings", { instrumentId: r.id }),
      }));

    const combined = [...holdingItems, ...all, ...remoteItems];
    if (!q) {
      return all;
    }
    return combined.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sub && item.sub.toLowerCase().includes(q)) ||
        item.section.toLowerCase().includes(q)
    );
  }, [
    query,
    holdings,
    remoteHits,
    pans,
    selectedPan,
    privacy,
    theme,
    mode,
      onNavigate,
    onOpenManual,
    onSyncAll,
    onTogglePrivacy,
      onSelectPan,
    sampleMode,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [items.length, query]);

  useEffect(() => {
    if (!open && !shortcutsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!open) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === "Enter" && items[activeIdx]) {
        e.preventDefault();
        items[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, shortcutsOpen, items, activeIdx, onClose, onCloseShortcuts]);

  // Both stay registered with useFocusTrap above as well, so an open panel's own trap underneath
  // stays inactive: only the topmost layer handles Tab and Escape.
  return (
    <>
      <BaseDialog.Root
        open={shortcutsOpen}
        onOpenChange={(next) => {
          if (!next) onCloseShortcuts();
        }}
      >
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className={backdropClass} />
          <BaseDialog.Viewport className="fixed inset-0 z-(--z-dialog) flex items-center justify-center p-4">
            <BaseDialog.Popup
              ref={shortcutsRef}
              aria-label="Keyboard shortcuts"
              className={cx(boxClass, "max-w-md")}
            >
              <div className={kit?.surface.sheet}>
              <div className="flex items-center justify-between px-4 py-3 border-b border-rule">
                <div className="flex items-center gap-2 font-semibold text-md">
                  <Keyboard className="w-4 h-4 text-accent" />
                  <span>Keyboard shortcuts</span>
                </div>
                <IconButton label="Close shortcuts" size="sm" onClick={onCloseShortcuts}>
                  <X />
                </IconButton>
              </div>
              <div className="p-4 divide-y divide-rule max-h-[70vh] overflow-y-auto">
                {SHORTCUTS_LIST.map((s) => (
                  <div key={s.label} className="py-2 flex items-center justify-between gap-3 text-base">
                    <span className="text-ink">{s.label}</span>
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {s.keys.map((k) => (
                        <kbd key={k} className="cv-kbd">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
              </div>
            </BaseDialog.Popup>
          </BaseDialog.Viewport>
        </BaseDialog.Portal>
      </BaseDialog.Root>

      <BaseDialog.Root
        open={open && !shortcutsOpen}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className={backdropClass} />
          <BaseDialog.Viewport className="fixed inset-0 z-(--z-dialog) flex items-start justify-center p-4 pt-24">
            <BaseDialog.Popup
              ref={paletteRef}
              aria-label="Command palette"
              initialFocus={inputRef}
              className={cx(boxClass, "max-w-xl")}
            >
              <div className={kit?.surface.sheet}>
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-rule">
                <Search className="w-4 h-4 text-ink-muted shrink-0" />
                <input
                  ref={inputRef}
                  type="text"
                  aria-label="Search commands, holdings and actions"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Jump to a screen, holding, PAN scope, or action…"
                  className="flex-1 min-w-0 bg-transparent text-md text-ink outline-none! placeholder:text-ink-muted"
                />
                <kbd className="cv-kbd">Esc</kbd>
              </div>

              <div className="max-h-[55vh] overflow-y-auto p-1.5 space-y-0.5">
                {items.length === 0 ? (
                  <div className="py-8 text-center text-base text-ink-muted">
                    No matching commands or holdings for &ldquo;{query}&rdquo;.
                  </div>
                ) : (
                  items.map((item, idx) => {
                    const Icon = item.icon;
                    const isActive = idx === activeIdx;
                    const prevSection = idx > 0 ? items[idx - 1].section : null;
                    return (
                      <React.Fragment key={item.id}>
                        {item.section !== prevSection && (
                          <div className="px-2.5 pt-2 pb-1 text-2xs font-semibold label-case tracking-wider text-ink-muted">
                            {item.section}
                          </div>
                        )}
                        <button
                          type="button"
                          onMouseEnter={() => setActiveIdx(idx)}
                          onClick={() => {
                            item.onSelect();
                            onClose();
                          }}
                          className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-item text-left motion-colors ${
                            isActive
                              ? "bg-accent-soft text-ink"
                              : "hover:bg-surface-hover"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`w-4 h-4 shrink-0 ${
                                isActive ? "text-accent" : "text-ink-muted"
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="text-base font-semibold truncate">{item.label}</div>
                              {item.sub && (
                                <div className="text-xs text-ink-muted truncate">
                                  {item.sub}
                                </div>
                              )}
                            </div>
                          </div>
                          {item.shortcut && (
                            <kbd className="cv-kbd shrink-0">{item.shortcut}</kbd>
                          )}
                        </button>
                      </React.Fragment>
                    );
                  })
                )}
              </div>
              </div>
            </BaseDialog.Popup>
          </BaseDialog.Viewport>
        </BaseDialog.Portal>
      </BaseDialog.Root>
    </>
  );
};
