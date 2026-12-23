import {
  Activity,
  ArrowLeftRight,
  Eye,
  FileSpreadsheet,
  Inbox,
  Keyboard,
  Layers,
  LayoutDashboard,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SunMoon,
  Users,
  X,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { panOptionLabel } from "../../lib/pan";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import type { components } from "../../api/schema";
import type { NavTab, PanOption, ThemeMode } from "../shell/AppShell";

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
  themeMode: ThemeMode;
  holdings: HoldingDto[];
  onNavigate: (tab: NavTab, extra?: { instrumentId?: number }) => void;
  onSelectPan: (pan: string) => void;
  onOpenManual: () => void;
  onSyncAll: () => void;
  onTogglePrivacy: () => void;
  onCycleTheme: () => void;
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

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  shortcutsOpen,
  onCloseShortcuts,
  pans,
  selectedPan,
  privacy,
  themeMode,
  holdings,
  onNavigate,
  onSelectPan,
  onOpenManual,
  onSyncAll,
  onTogglePrivacy,
  onCycleTheme,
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
      {
        id: "act-theme",
        section: "Actions",
        label: `Cycle theme (current: ${themeMode})`,
        sub: "Switch between System, Light, and Dark",
        icon: SunMoon,
        onSelect: onCycleTheme,
      },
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
    themeMode,
    onNavigate,
    onOpenManual,
    onSyncAll,
    onTogglePrivacy,
    onCycleTheme,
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

  if (shortcutsOpen) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        onClick={onCloseShortcuts}
      >
        <div
          ref={shortcutsRef}
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] shadow-[var(--cv-shadow-raised)] overflow-hidden outline-none"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--cv-rule)]">
            <div className="flex items-center gap-2 font-semibold text-[14px]">
              <Keyboard className="w-4 h-4 text-[var(--cv-accent)]" />
              <span>Keyboard shortcuts</span>
            </div>
            <button
              type="button"
              onClick={onCloseShortcuts}
              aria-label="Close shortcuts"
              className="p-1 rounded-[2px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-4 divide-y divide-[var(--cv-rule)] max-h-[70vh] overflow-y-auto">
            {SHORTCUTS_LIST.map((s) => (
              <div key={s.label} className="py-2 flex items-center justify-between gap-3 text-[13px]">
                <span className="text-[var(--cv-ink)]">{s.label}</span>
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
      </div>
    );
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[12vh] p-4"
      onClick={onClose}
    >
      <div
        ref={paletteRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] shadow-[var(--cv-shadow-raised)] overflow-hidden outline-none"
      >
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-[var(--cv-rule)]">
          <Search className="w-4 h-4 text-[var(--cv-ink-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Search commands, holdings and actions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a screen, holding, PAN scope, or action…"
            className="flex-1 min-w-0 bg-transparent text-[14px] text-[var(--cv-ink)] placeholder:text-[var(--cv-ink-muted)]"
          />
          <kbd className="cv-kbd">Esc</kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-1.5 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-[var(--cv-ink-muted)]">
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
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--cv-ink-muted)]">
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
                    className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-[2px] text-left transition-colors ${
                      isActive
                        ? "bg-[var(--cv-accent-soft)] text-[var(--cv-ink)]"
                        : "hover:bg-[var(--cv-surface-sunken)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? "text-[var(--cv-accent)]" : "text-[var(--cv-ink-muted)]"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold truncate">{item.label}</div>
                        {item.sub && (
                          <div className="text-[11px] text-[var(--cv-ink-muted)] truncate">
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
    </div>
  );
};
