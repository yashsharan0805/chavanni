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
  MoreHorizontal,
  PieChart,
  RefreshCw,
  Search,
  Settings,
} from "../ui/icons";
import React, { useEffect, useRef, useState } from "react";
import { ASSET_BUCKETS } from "../../lib/buckets";
import { panOptionLabel } from "../../lib/pan";
import { BrandMark } from "../common/BrandMark";
import { ThemeMenu } from "../common/ThemePicker";
import { Badge, Button, IconButton, SegmentedControl, Select, Spinner } from "../ui";

export type NavTab =
  | "overview"
  | "holdings"
  | "health"
  | "tax"
  | "inbox"
  | "reconcile"
  | "overlap"
  | "settings";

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

  // The asset filter is drawn by the chosen theme, so hover and focus are read on its group and
  // matched to a bucket through the data-bucket mark inside each segment.
  const activeBucketRef = useRef<string | null>(null);
  const leaveBucket = () => {
    const id = activeBucketRef.current;
    if (!id) return;
    activeBucketRef.current = null;
    clearIntent(`bucket:${id}`);
    onCancelPrefetchBucket?.(id);
  };
  const enterBucket = (target: EventTarget) => {
    const id = (target as HTMLElement)
      .closest("button, label, [role=radio]")
      ?.querySelector<HTMLElement>("[data-bucket]")?.dataset.bucket;
    if (id && id === activeBucketRef.current) return;
    leaveBucket();
    if (!id) return;
    activeBucketRef.current = id;
    scheduleIntent(`bucket:${id}`, () => onPrefetchBucket?.(id));
  };
  const bucketIntentProps = {
    onPointerOver: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse") enterBucket(e.target);
    },
    onPointerLeave: leaveBucket,
    onFocus: (e: React.FocusEvent<HTMLElement>) => enterBucket(e.target),
    onBlur: leaveBucket,
  };
  const chooseBucket = (id: string) => {
    clearIntent(`bucket:${id}`);
    onSelectBucket(id);
  };
  const bucketItems = ASSET_BUCKETS.map((b) => ({
    value: b.id as string,
    label: (
      <span data-bucket={b.id} className="inline-flex items-center gap-1">
        {b.label}
        {loading && selectedBucket === b.id && <Spinner className="size-2.5" />}
      </span>
    ),
  }));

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


  const showScopeBar = SCOPE_TABS.has(activeTab);

  const mobilePrimaryTabs: NavTab[] = ["overview", "holdings", "health", "tax", "inbox"];
  const mobileMoreTabs: NavTab[] = ["reconcile", "overlap", "settings"];

  return (
    <div
      className="min-h-screen flex bg-surface text-ink"
      style={{ "--cv-top-bar": sampleMode ? "88px" : "53px" } as React.CSSProperties}
    >
      {/* Desktop & Tablet Left Rail: contents spine at xl, 60px at md */}
      <aside aria-label="Left navigation rail" className="cv-rail hidden md:flex md:flex-col md:w-[60px] xl:w-[188px] shrink-0 border-r border-rule bg-rail sticky top-0 h-screen">
        <div className="h-header px-3.5 flex items-center gap-2.5 border-b border-rule">
          <BrandMark size={30} />
          <div className="hidden xl:block min-w-0">
            <div className="cv-wordmark font-serif-display text-xl font-semibold leading-none tracking-tight text-ink">
              Chavanni
            </div>
            <div className="cv-tagline text-2xs label-case tracking-caps font-semibold text-ink-muted mt-1.5 font-label">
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
                aria-current={active ? "page" : undefined}
                className={`cv-nav-item relative w-full flex items-center justify-between gap-2 px-2 py-1.5 text-base motion-colors ${
                  active
                    ? "text-ink font-semibold"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="cv-nav-mark absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-indicator"
                  />
                )}
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className="cv-nav-index hidden xl:inline font-mono-figure text-2xs text-ink-muted w-4 shrink-0" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <Icon className="cv-nav-icon w-4 h-4 shrink-0 xl:hidden" aria-hidden="true" />
                  <span className="cv-nav-label hidden xl:inline truncate font-serif-display text-md">
                    {item.label}
                  </span>
                  <span className="sr-only xl:hidden">{item.label}</span>
                </span>
                {badge && badge.count > 0 && (
                  <>
                    <span
                      className={`hidden xl:inline font-mono-figure text-2xs shrink-0 ${
                        badge.tone === "warning"
                          ? "text-warning"
                          : "text-accent"
                      }`}
                    >
                      {badge.count > 99 ? "99+" : badge.count}
                    </span>
                    <span
                      className={`absolute top-0.5 right-0.5 xl:hidden inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-badge text-2xs font-semibold ${
                        badge.tone === "warning"
                          ? "bg-warning-soft text-warning"
                          : "bg-accent-soft text-accent"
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

        <div className="p-2.5 border-t border-rule space-y-1.5 hidden xl:block">
          <div className="flex items-center gap-1.5">
            <Button size="sm" className="flex-1" onClick={onOpenCommandPalette}>
              <span className="flex flex-1 items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <Search />
                  <span>Quick jump</span>
                </span>
                <kbd className="cv-kbd">⌘K</kbd>
              </span>
            </Button>
            <IconButton
              label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              variant="secondary"
              size="sm"
              onClick={onOpenShortcuts}
            >
              <Keyboard />
            </IconButton>
          </div>
          <div className="px-1 font-mono-figure text-2xs tracking-wide text-ink-muted">
            Saved locally
          </div>
        </div>
      </aside>

      {/* Main Column + Optional Push Right Panel */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Contextual Top Bar + permanent sample strip */}
        <header className="cv-topbar sticky top-0 z-(--z-chrome) bg-surface border-b border-rule-strong">
        <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 sm:px-6 xl:grid-cols-[auto_minmax(0,1fr)_auto] xl:gap-x-3">
          <div className="col-start-1 row-start-1 flex min-h-header min-w-0 items-center gap-2.5">
            <div className="md:hidden shrink-0">
              <BrandMark size={24} />
            </div>

            {showScopeBar ? (
              <>
                <span className="cv-scope-label font-label text-2xs label-case tracking-label font-semibold text-ink-muted hidden lg:inline">
                  Scope
                </span>
                <span
                  className="inline-flex min-w-0"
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
                >
                  <Select
                    label="PAN scope"
                    appearance="plain"
                    value={selectedPan}
                    onValueChange={(next) => {
                      clearIntent("pan");
                      onSelectPan(next);
                    }}
                    options={[
                      { value: "", label: "Family (All PANs)" },
                      ...pans.map((p) => ({ value: p.pan_id, label: panOptionLabel(p) })),
                    ]}
                    className="max-w-44"
                  />
                </span>
              </>
            ) : (
              <div className="flex items-center gap-2 text-base font-semibold text-ink">
                <span>
                  {FLAT_NAV.find((n) => n.id === activeTab)?.label || "Chavanni"}
                </span>
                <span className="hidden sm:inline text-sm font-normal text-ink-muted">
                  · Household-wide
                </span>
              </div>
            )}
          </div>

          {showScopeBar && (
            <div
              className="col-span-full row-start-2 flex min-w-0 items-center gap-1 pb-1.5 xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:gap-x-2 xl:py-1"
              role="group"
              aria-label="Asset type"
              aria-busy={loading ? true : undefined}
            >
              <div className="min-w-0" {...bucketIntentProps}>
                <SegmentedControl
                  label="Asset filters"
                  size="sm"
                  value={bankAccountsActive ? "" : selectedBucket}
                  onValueChange={chooseBucket}
                  items={bucketItems}
                />
              </div>
              <Button
                size="sm"
                variant={bankAccountsActive ? "primary" : undefined}
                aria-pressed={bankAccountsActive}
                className="shrink-0 whitespace-nowrap"
                onClick={() => {
                  leaveBucket();
                  clearIntent();
                  onOpenBankAccounts();
                }}
              >
                Bank accounts
              </Button>
            </div>
          )}

          <div className="col-start-2 row-start-1 flex items-center gap-1.5 xl:col-start-3">
            {loading && (
              <Badge role="status" aria-live="polite" tone="accent">
                <RefreshCw className="animate-spin" />
                <span className="hidden sm:inline">Updating…</span>
              </Badge>
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={onOpenCommandPalette}
              title="Quick jump & search (Ctrl/⌘K)"
              aria-label="Search ⌘K, open quick jump command palette"
              icon={<Search />}
            >
              <span className="hidden xl:inline">Search…</span>
              <kbd className="cv-kbd hidden lg:inline-flex">⌘K</kbd>
            </Button>

            <Button
              size="sm"
              onClick={onTogglePrivacy}
              title="Toggle privacy masking (shortcut: P)"
              aria-pressed={privacy}
              icon={privacy ? <EyeOff /> : <Eye />}
            >
              <span className="sr-only sm:not-sr-only">{privacy ? "Masked" : "Privacy"}</span>
            </Button>

            <ThemeMenu />

            <IconButton label="Sign out" size="sm" onClick={onLogout}>
              <LogOut />
            </IconButton>
          </div>

          {loading && (
            <div
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-[2px] bg-indicator animate-pulse"
            />
          )}
        </div>
        {sampleMode && (
          <div
            role="status"
            aria-label="Sample data"
            className="px-3 sm:px-6 py-1.5 border-t border-highlight/50 bg-highlight-soft text-sm text-ink flex items-center justify-between gap-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="inline-flex shrink-0 items-center font-label text-2xs font-semibold label-case tracking-label text-highlight">
                Sample data
              </span>
              <span className="hidden sm:inline text-sm text-ink-muted">
                Made-up numbers. Your ledger is unchanged; feeds do not run.
              </span>
              <span className="sm:hidden truncate text-sm text-ink-muted">
                Made-up numbers · your ledger is unchanged
              </span>
            </div>
            <Button
              size="sm"
              title="Leave sample data and delete the sample database"
              onClick={() => void onLeaveSample?.()}
            >
              Leave
            </Button>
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
        className="md:hidden fixed bottom-0 inset-x-0 z-(--z-chrome) bg-surface-raised border-t border-rule-strong flex items-center justify-around h-14 px-0.5"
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
              className={`relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1 text-xs ${
                active ? "text-accent font-semibold" : "text-ink-muted"
              }`}
            >
              <span className="inline-flex items-center justify-center" aria-hidden="true">
                <Icon className="w-4 h-4 shrink-0" />
              </span>
              <span className="truncate max-w-full">{item.shortLabel}</span>
              {badge && badge.count > 0 && (
                <>
                  <span
                    className={`absolute top-0.5 right-1 inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-full text-2xs leading-none font-semibold ${
                      badge.tone === "warning"
                        ? "bg-warning text-warning-ink"
                        : "bg-accent text-accent-ink"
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
            className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 text-xs ${
              mobileMoreTabs.includes(activeTab)
                ? "text-accent font-semibold"
                : "text-ink-muted"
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
              className="absolute bottom-14 right-0 w-48 rounded-popup border border-rule-strong bg-surface-raised shadow-raised p-1.5"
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
                    className={`w-full flex items-center gap-2 px-3 py-2 text-base rounded-item ${
                      active
                        ? "bg-accent-soft text-accent font-semibold"
                        : "hover:bg-surface-hover"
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
