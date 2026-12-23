import {
  Activity,
  ArrowLeftRight,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Inbox,
  Keyboard,
  Layers,
  LayoutDashboard,
  LogOut,
  Monitor,
  Moon,
  MoreHorizontal,
  PieChart,
  RefreshCw,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { ASSET_BUCKETS } from "../../lib/buckets";
import { panOptionLabel } from "../../lib/pan";
import { BrandMark } from "../common/BrandMark";

export type NavTab =
  | "overview"
  | "holdings"
  | "health"
  | "tax"
  | "inbox"
  | "reconcile"
  | "overlap"
  | "settings";

export type ThemeMode = "system" | "light" | "dark";

export interface PanOption {
  pan: string;
  /** Opaque id: the value used for the scope and in URLs, never the PAN. */
  pan_id: string;
  label: string;
}

export interface NavBadge {
  count: number;
  tone: "warning" | "info";
  label?: string;
}

export interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  pans: PanOption[];
  selectedPan: string;
  onSelectPan: (pan: string) => void;
  selectedBucket: string;
  onSelectBucket: (bucket: string) => void;
  bankAccountsActive: boolean;
  onOpenBankAccounts: () => void;
  privacy: boolean;
  onTogglePrivacy: () => void;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onLogout: () => void;
  dataMode?: "real" | "sample";
  sampleMode?: boolean;
  onLeaveSample?: () => void | Promise<void>;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  onPrefetchBucket?: (bucket: string) => void;
  onCancelPrefetchBucket?: (bucket: string) => void;
  onPrefetchPanChoices?: () => void;
  onCancelPrefetchPanChoices?: () => void;
  badges?: Partial<Record<NavTab, NavBadge>>;
  loading?: boolean;
  rightPanel?: React.ReactNode;
  children: React.ReactNode;
}

const NAV_GROUPS: Array<{
  title: string;
  items: Array<{
    id: NavTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}> = [
  {
    title: "Portfolio",
    items: [
      { id: "overview", label: "Summary", shortLabel: "Summary", icon: LayoutDashboard },
      { id: "holdings", label: "Holdings", shortLabel: "Holdings", icon: Layers },
      { id: "health", label: "Quality", shortLabel: "Quality", icon: Activity },
      { id: "overlap", label: "Look-through", shortLabel: "Look", icon: PieChart },
    ],
  },
  {
    title: "Operations",
    items: [
      { id: "inbox", label: "Inbox", shortLabel: "Inbox", icon: Inbox },
      { id: "reconcile", label: "Reconcile", shortLabel: "Reconcile", icon: ArrowLeftRight },
    ],
  },
  {
    title: "Tax & System",
    items: [
      { id: "tax", label: "Tax", shortLabel: "Tax", icon: FileSpreadsheet },
      { id: "settings", label: "Settings", shortLabel: "Settings", icon: Settings },
    ],
  },
];

const FLAT_NAV = NAV_GROUPS.flatMap((g) => g.items);

const SCOPE_TABS = new Set<NavTab>(["overview", "holdings", "health", "tax", "reconcile", "overlap"]);
const SCOPE_BUTTONS = [...ASSET_BUCKETS, { id: "bank", label: "Bank accounts" }] as const;

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  onSelectTab,
  pans,
  selectedPan,
  onSelectPan,
  selectedBucket,
  onSelectBucket,
  bankAccountsActive,
  onOpenBankAccounts,
  privacy,
  onTogglePrivacy,
  themeMode,
  onCycleTheme,
  onLogout,
  dataMode = "real",
  sampleMode = dataMode === "sample",
  onLeaveSample,
  onOpenCommandPalette,
  onOpenShortcuts,
  onPrefetchBucket,
  onCancelPrefetchBucket,
  onPrefetchPanChoices,
  onCancelPrefetchPanChoices,
  badges = {},
  loading = false,
  rightPanel,
  children,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const intentTimerRef = useRef<number | null>(null);
  const intentRef = useRef<string | null>(null);
  const intentRunRef = useRef<(() => void) | null>(null);

  const clearIntent = (id?: string) => {
    if (id && intentRef.current !== id) return;
    if (intentTimerRef.current !== null) {
      window.clearTimeout(intentTimerRef.current);
      intentTimerRef.current = null;
    }
    intentRef.current = null;
    intentRunRef.current = null;
  };

  const scheduleIntent = (id: string, run: () => void, delayMs = 100) => {
    clearIntent();
    intentRef.current = id;
    intentRunRef.current = run;
    intentTimerRef.current = window.setTimeout(() => {
      intentTimerRef.current = null;
      if (intentRef.current !== id) return;
      intentRef.current = null;
      const runNow = intentRunRef.current;
      intentRunRef.current = null;
      if (document.visibilityState === "hidden" || window.innerWidth < 640) return;
      runNow?.();
    }, delayMs);
  };

  useEffect(() => {
    return () => {
      if (intentTimerRef.current !== null) {
        window.clearTimeout(intentTimerRef.current);
        intentTimerRef.current = null;
      }
      intentRef.current = null;
      intentRunRef.current = null;
    };
  }, [
    activeTab,
    selectedPan,
    selectedBucket,
    dataMode,
    onPrefetchBucket,
    onPrefetchPanChoices,
  ]);

  const bucketIntentProps = (bucketId: string) => ({
    onPointerEnter: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === "mouse") {
        scheduleIntent(`bucket:${bucketId}`, () => onPrefetchBucket?.(bucketId));
      }
    },
    onPointerLeave: () => {
      clearIntent(`bucket:${bucketId}`);
      onCancelPrefetchBucket?.(bucketId);
    },
    onFocus: () => scheduleIntent(`bucket:${bucketId}`, () => onPrefetchBucket?.(bucketId)),
    onBlur: () => {
      clearIntent(`bucket:${bucketId}`);
      onCancelPrefetchBucket?.(bucketId);
    },
  });

  useEffect(() => {
    if (!moreOpen) return;
    const first = moreMenuRef.current?.querySelector<HTMLButtonElement>("button");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    };
    const onPress = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!moreMenuRef.current?.contains(target) && !moreButtonRef.current?.contains(target)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPress, true);
    };
  }, [moreOpen]);

  const ThemeIcon =
    themeMode === "light" ? Sun : themeMode === "dark" ? Moon : Monitor;

  const showScopeBar = SCOPE_TABS.has(activeTab);

  const mobilePrimaryTabs: NavTab[] = ["overview", "holdings", "health", "tax", "inbox"];
  const mobileMoreTabs: NavTab[] = ["reconcile", "overlap", "settings"];

  return (
    <div className="min-h-screen flex bg-[var(--cv-surface)] text-[var(--cv-ink)]">
      {/* Desktop & Tablet Left Rail: contents spine at xl, 60px at md */}
      <aside aria-label="Left navigation rail" className="hidden md:flex md:flex-col md:w-[60px] xl:w-[188px] shrink-0 border-r border-[var(--cv-rule)] bg-[var(--cv-rail)] sticky top-0 h-screen">
        <div className="h-[52px] px-3.5 flex items-center gap-2.5 border-b border-[var(--cv-rule)]">
          <BrandMark size={30} />
          <div className="hidden xl:block min-w-0">
            <div className="font-serif-display text-[20px] font-semibold leading-none tracking-tight text-[var(--cv-ink)]">
              Chavanni
            </div>
            <div className="text-[7px] uppercase tracking-[0.18em] font-semibold text-[var(--cv-ink-muted)] mt-1.5 font-mono-code">
              Wealth passbook
            </div>
          </div>
        </div>

        <nav className="flex-1 py-3 px-2 space-y-0.5 overflow-y-auto" aria-label="Primary">
          {FLAT_NAV.map((item, index) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const badge = badges[item.id];
            return (
              <button
                key={item.id}
                type="button"
                title={
                  badge && badge.count > 0
                    ? `${item.label} — ${badge.label ?? `${badge.count} item${badge.count === 1 ? "" : "s"} need attention`}`
                    : item.label
                }
                onClick={() => onSelectTab(item.id)}
                className={`relative w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[13px] transition-colors ${
                  active
                    ? "text-[var(--cv-ink)] font-semibold"
                    : "text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-[var(--cv-accent)]"
                  />
                )}
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className="hidden xl:inline font-mono-code text-[9px] text-[var(--cv-ink-muted)] w-4 shrink-0" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <Icon className="w-4 h-4 shrink-0 xl:hidden" aria-hidden="true" />
                  <span className="hidden xl:inline truncate font-serif-display text-[14px]">
                    {item.label}
                  </span>
                  <span className="sr-only xl:hidden">{item.label}</span>
                </span>
                {badge && badge.count > 0 && (
                  <>
                    <span
                      className={`hidden xl:inline font-mono-code text-[10px] shrink-0 ${
                        badge.tone === "warning"
                          ? "text-[var(--cv-warning)]"
                          : "text-[var(--cv-accent)]"
                      }`}
                    >
                      {badge.count > 99 ? "99+" : badge.count}
                    </span>
                    <span
                      className={`absolute top-0.5 right-0.5 xl:hidden inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-[2px] text-[9px] font-semibold ${
                        badge.tone === "warning"
                          ? "bg-[var(--cv-warning-soft)] text-[var(--cv-warning)]"
                          : "bg-[var(--cv-accent-soft)] text-[var(--cv-accent)]"
                      }`}
                    >
                      {badge.count > 99 ? "99+" : badge.count}
                    </span>
                    <span className="sr-only">
                      {" "}{badge.label ?? `item${badge.count === 1 ? "" : "s"} need attention`}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-2.5 border-t border-[var(--cv-rule)] space-y-1.5 hidden xl:block">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="flex-1 flex items-center justify-between px-2 py-1 border border-[var(--cv-rule)] bg-transparent text-[11px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)] hover:border-[var(--cv-rule-strong)] transition-colors"
            >
              <span className="inline-flex items-center gap-1.5">
                <Search className="w-3 h-3" />
                <span>Quick jump</span>
              </span>
              <kbd className="cv-kbd">⌘K</kbd>
            </button>
            <button
              type="button"
              onClick={onOpenShortcuts}
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
              className="p-1.5 border border-[var(--cv-rule)] bg-transparent text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
            >
              <Keyboard className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="px-1 font-mono-code text-[9px] tracking-[0.03em] text-[var(--cv-ink-muted)]">
            Saved here · 20 Dec
          </div>
        </div>
      </aside>

      {/* Main Column + Optional Push Right Panel */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Contextual Top Bar + permanent sample strip */}
        <header className="sticky top-0 z-30 bg-[var(--cv-surface)] border-b border-[var(--cv-rule-strong)]">
        <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 sm:px-6 xl:grid-cols-[auto_minmax(0,1fr)_auto] xl:gap-x-3">
          <div className="col-start-1 row-start-1 flex min-h-[52px] min-w-0 items-center gap-2.5">
            <div className="md:hidden shrink-0">
              <BrandMark size={24} />
            </div>

            {showScopeBar ? (
              <>
                <span className="font-mono-code text-[9px] uppercase tracking-[0.14em] font-semibold text-[var(--cv-ink-muted)] hidden lg:inline">
                  Scope
                </span>
                <select
                  aria-label="PAN scope"
                  value={selectedPan}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") {
                      scheduleIntent("pan", () => onPrefetchPanChoices?.());
                    }
                  }}
                  onPointerLeave={() => {
                    clearIntent("pan");
                    onCancelPrefetchPanChoices?.();
                  }}
                  onFocus={() => scheduleIntent("pan", () => onPrefetchPanChoices?.(), 250)}
                  onBlur={() => {
                    clearIntent("pan");
                    onCancelPrefetchPanChoices?.();
                  }}
                  onChange={(e) => {
                    clearIntent("pan");
                    onSelectPan(e.target.value);
                  }}
                  className="min-w-0 max-w-[170px] xl:max-w-[200px] truncate text-[13px] font-medium px-0.5 py-0.5 rounded-none border-0 border-b border-[var(--cv-rule-strong)] bg-transparent text-[var(--cv-ink)]"
                >
                  <option value="">Family (All PANs)</option>
                  {pans.map((p) => (
                    <option key={p.pan_id} value={p.pan_id}>
                      {panOptionLabel(p)}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--cv-ink)]">
                <span>
                  {FLAT_NAV.find((n) => n.id === activeTab)?.label || "Chavanni"}
                </span>
                <span className="hidden sm:inline text-[12px] font-normal text-[var(--cv-ink-muted)]">
                  · Household-wide
                </span>
              </div>
            )}
          </div>

          {showScopeBar && (
            <div
              className="col-span-full row-start-2 flex flex-wrap items-center gap-1 pb-1.5 xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:gap-x-3 xl:py-1"
              role="group"
              aria-label="Asset type"
              aria-busy={loading ? true : undefined}
            >
              {SCOPE_BUTTONS.map(({ id, label }) => {
                const isBank = id === "bank";
                const pressed = isBank ? bankAccountsActive : !bankAccountsActive && selectedBucket === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={pressed}
                    {...(isBank ? {} : bucketIntentProps(id))}
                    onClick={() => {
                      clearIntent();
                      if (isBank) onOpenBankAccounts();
                      else onSelectBucket(id);
                    }}
                    className={`border px-2 py-1 text-[12px] whitespace-nowrap transition-colors xl:px-0 xl:py-0.5 xl:border-x-0 xl:border-t-0 xl:border-b-2 ${
                      pressed
                        ? "border-[var(--cv-accent)] bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold xl:bg-transparent xl:text-[var(--cv-ink)]"
                        : "border-[var(--cv-rule)] bg-[var(--cv-surface-raised)] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)] xl:border-transparent xl:bg-transparent"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1">
                      {label}
                      {loading && pressed && !isBank && (
                        <span
                          aria-hidden="true"
                          className="inline-block w-2.5 h-2.5 rounded-full border-2 border-current border-t-transparent animate-spin"
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="col-start-2 row-start-1 flex items-center gap-1.5 xl:col-start-3">
            {loading && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] border border-[var(--cv-accent)]/40 bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] text-[11px] font-semibold"
              >
                <RefreshCw className="w-3 h-3 animate-spin" />
                <span className="hidden sm:inline">Updating…</span>
              </span>
            )}

            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="Quick jump & search (Ctrl/⌘K)"
              aria-label="Search ⌘K, open quick jump command palette"
              className="inline-flex items-center gap-1.5 px-1.5 py-1 text-[12px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Search…</span>
              <kbd className="cv-kbd hidden lg:inline-flex">⌘K</kbd>
            </button>

            <button
              type="button"
              onClick={onTogglePrivacy}
              title="Toggle privacy masking (shortcut: P)"
              aria-pressed={privacy}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] border text-[12px] transition-colors ${
                privacy
                  ? "border-[var(--cv-accent)] bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] font-semibold"
                  : "border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
              }`}
            >
              {privacy ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{privacy ? "Masked" : "Privacy"}</span>
            </button>

            <button
              type="button"
              onClick={onCycleTheme}
              title={`Theme: ${themeMode} (click to switch)`}
              aria-label={`Theme: ${themeMode}`}
              className="inline-flex items-center gap-1 px-1.5 py-1 text-[12px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
            >
              <ThemeIcon className="w-3.5 h-3.5" />
              <span className="hidden sm:inline capitalize">{themeMode}</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign out"
              className="inline-flex items-center gap-1 px-1.5 py-1 text-[12px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-loss)]"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>

          {loading && (
            <div
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--cv-accent)] animate-pulse"
            />
          )}
        </div>
        {sampleMode && (
          <div
            role="status"
            aria-label="Sample data"
            className="px-3 sm:px-6 py-1.5 border-t border-[var(--cv-gold)]/50 bg-[var(--cv-gold-soft)] text-[12px] text-[var(--cv-ink)] flex items-center justify-between gap-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="inline-flex shrink-0 items-center font-mono-code text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--cv-gold)]">
                Sample data
              </span>
              <span className="hidden sm:inline text-[12px] text-[var(--cv-ink-muted)]">
                Made-up numbers. Your ledger is unchanged; feeds do not run.
              </span>
              <span className="sm:hidden truncate text-[11.5px] text-[var(--cv-ink-muted)]">
                Made-up numbers · your ledger is unchanged
              </span>
            </div>
            <button
              type="button"
              title="Leave sample data and delete the sample database"
              onClick={() => void onLeaveSample?.()}
              className="shrink-0 px-2 py-0.5 border border-[var(--cv-rule-strong)] bg-transparent text-[12px] font-semibold hover:border-[var(--cv-accent)]"
            >
              Leave
            </button>
          </div>
        )}
        </header>

        <div className="flex-1 flex min-w-0">
          <main className="flex-1 min-w-0 p-4 sm:p-6 pb-24 md:pb-8 max-w-[1600px]">
            {children}
          </main>
          {rightPanel}
        </div>
      </div>

      {/* Mobile Bottom Tab Bar (<768px) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-20 bg-[var(--cv-surface-raised)] border-t border-[var(--cv-rule-strong)] flex items-center justify-around h-14 px-0.5"
      >
        {mobilePrimaryTabs.map((tabId) => {
          const item = FLAT_NAV.find((n) => n.id === tabId)!;
          const Icon = item.icon;
          const active = activeTab === item.id;
          const badge = badges[item.id];
          return (
            <button
              key={item.id}
              type="button"
              title={
                badge && badge.count > 0
                  ? `${item.label} — ${badge.label ?? `${badge.count} item${badge.count === 1 ? "" : "s"} need attention`}`
                  : item.label
              }
              onClick={() => {
                onSelectTab(item.id);
                setMoreOpen(false);
              }}
              className={`relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1 text-[11px] ${
                active ? "text-[var(--cv-accent)] font-semibold" : "text-[var(--cv-ink-muted)]"
              }`}
            >
              <span className="inline-flex items-center justify-center" aria-hidden="true">
                <Icon className="w-4 h-4 shrink-0" />
              </span>
              <span className="truncate max-w-full">{item.shortLabel}</span>
              {badge && badge.count > 0 && (
                <>
                  <span
                    className={`absolute top-0.5 right-1 inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-full text-[9px] leading-none font-semibold ${
                      badge.tone === "warning"
                        ? "bg-[var(--cv-warning)] text-[var(--cv-warning-ink)]"
                        : "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)]"
                    }`}
                  >
                    {badge.count > 99 ? "99+" : badge.count}
                  </span>
                  <span className="sr-only">
                    {" "}{badge.label ?? `item${badge.count === 1 ? "" : "s"} need attention`}
                  </span>
                </>
              )}
            </button>
          );
        })}
        <div className="relative">
          <button
            ref={moreButtonRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 text-[11px] ${
              mobileMoreTabs.includes(activeTab)
                ? "text-[var(--cv-accent)] font-semibold"
                : "text-[var(--cv-ink-muted)]"
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
            <span>More</span>
          </button>
          {moreOpen && (
            <div
              ref={moreMenuRef}
              role="menu"
              aria-label="More screens"
              className="absolute bottom-14 right-0 w-48 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] shadow-[var(--cv-shadow-raised)] p-1.5"
            >
              {mobileMoreTabs.map((tabId) => {
                const item = FLAT_NAV.find((n) => n.id === tabId)!;
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSelectTab(item.id);
                      setMoreOpen(false);
                    }}
                    className={`w-full flex items-center gap-2 px-3 py-2 text-[13px] rounded-[2px] ${
                      active
                        ? "bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] font-semibold"
                        : "hover:bg-[var(--cv-surface-sunken)]"
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </nav>
    </div>
  );
};
