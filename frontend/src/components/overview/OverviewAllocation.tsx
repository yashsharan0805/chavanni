import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ECharts } from "echarts";
import type { components } from "../../api/schema";
import { loadECharts } from "../../charts/echartsLoader";
import { LedgerChart } from "../../charts/LedgerChart";
import { readChartTokens } from "../../charts/theme";
import { Money } from "../money/Money";
import { fmtCompactInr, chartSwatches } from "../../lib/overview";
import { buildSectorBarOption } from "../../lib/overviewCharts";
import { Button, Card, SegmentedControl } from "../ui";
import { RefreshCw } from "../ui/icons";

const BREAKDOWN_ITEMS = [
  { value: "cap", label: "Market Cap" },
  { value: "sector", label: "Top Sectors" },
] as const;

type OverviewResponse = components["schemas"]["OverviewResponse"];

interface MarketCapEmptyState {
  kind: "no-holdings" | "unpriced" | "missing-metadata";
  message: string;
  showSyncAction: boolean;
  allUnclassified: boolean;
}

function getMarketCapEmptyState(
  data: OverviewResponse,
  capMix: NonNullable<OverviewResponse["market_cap_mix"]>,
  privacy: boolean
): MarketCapEmptyState | null {
  const allUnclassified =
    capMix.length > 0 && capMix.every((s) => s.label.trim().toLowerCase() === "unclassified");

  if (capMix.length > 0 && !allUnclassified) {
    return null;
  }

  const eligibleCount = data.market_cap_eligible_count ?? 0;
  const unpricedCount = data.market_cap_unpriced_count ?? 0;
  const hasPricedEligible = eligibleCount > unpricedCount;
  const hasUnpricedEligible = unpricedCount > 0;

  if (allUnclassified) {
    const unclassifiedTotal = capMix.reduce((sum, s) => sum + Number(s.value || 0), 0);
    const totalSuffix =
      unclassifiedTotal > 0 ? ` (${fmtCompactInr(unclassifiedTotal, privacy)})` : "";
    return {
      kind: "missing-metadata",
      message: hasUnpricedEligible
        ? `Market cap is unavailable for all identified company holdings${totalSuffix}. Run Sync feeds for prices, equity metadata, or MF Monthly Holdings to compute market-cap mix.`
        : `Market cap is unavailable for all identified company holdings${totalSuffix}. Run Sync feeds for equity metadata or MF Monthly Holdings to compute market-cap mix.`,
      showSyncAction: true,
      allUnclassified: true,
    };
  }

  if (eligibleCount === 0) {
    return {
      kind: "no-holdings",
      message: "No equity holdings in this scope.",
      showSyncAction: false,
      allUnclassified: false,
    };
  }

  if (!hasPricedEligible && hasUnpricedEligible) {
    return {
      kind: "unpriced",
      message:
        "Equity prices haven't been synced yet. Run Sync feeds to fetch latest prices and compute market-cap mix.",
      showSyncAction: true,
      allUnclassified: false,
    };
  }

  return {
    kind: "missing-metadata",
    message: hasUnpricedEligible
      ? "No market-cap data in this scope yet. Run Sync feeds for prices, equity metadata, or MF Monthly Holdings."
      : "No market-cap data in this scope yet. Run Sync feeds for equity metadata or MF Monthly Holdings.",
    showSyncAction: true,
    allUnclassified: false,
  };
}

export const OverviewAllocation: React.FC<{
  data: OverviewResponse;
  privacy: boolean;
  themeKey: string;
  syncing?: boolean;
  sampleMode?: boolean;
  onSyncAll?: () => void;
}> = ({ data, privacy, themeKey, syncing = false, sampleMode = false, onSyncAll }) => {
  const [breakdownMode, setBreakdownMode] = useState<"cap" | "sector">("cap");
  const [assetShowTable, setAssetShowTable] = useState(false);
  const [capShowTable, setCapShowTable] = useState(false);
  const [assetChartError, setAssetChartError] = useState(false);
  const donutRef = useRef<HTMLDivElement | null>(null);
  const assetMix = useMemo(() => data.asset_mix || [], [data.asset_mix]);
  const capMix = useMemo(() => data.market_cap_mix || [], [data.market_cap_mix]);
  const sectorMix = useMemo(() => data.sector_mix || [], [data.sector_mix]);
  const capEmptyState = useMemo(
    () => getMarketCapEmptyState(data, capMix, privacy),
    [data, capMix, privacy]
  );
  const sectorBarOption = useMemo(
    () => buildSectorBarOption(sectorMix, privacy),
    [sectorMix, privacy]
  );

  const renderCapEmptyState = (compact = false) => {
    if (!capEmptyState) return null;
    return (
      <div
        className={
          compact
            ? "mb-3 flex flex-wrap items-center justify-between gap-2 rounded-box border border-rule bg-surface px-3 py-2 text-sm text-ink-muted"
            : "my-auto py-8 px-4 flex flex-col items-center justify-center gap-3 text-center text-sm text-ink-muted"
        }
      >
        <p className={compact ? "leading-snug" : "max-w-sm leading-relaxed"}>
          {capEmptyState.message}
        </p>
        {capEmptyState.showSyncAction && onSyncAll && (
          <Button
            size="sm"
            loading={syncing}
            disabled={syncing || sampleMode}
            title={sampleMode ? "Not available with sample data" : undefined}
            onClick={onSyncAll}
            icon={<RefreshCw />}
            className="shrink-0"
          >
            {syncing ? "Syncing…" : "Sync feeds"}
          </Button>
        )}
      </div>
    );
  };
  useEffect(() => {
    if (assetShowTable || !donutRef.current || assetMix.length === 0) return;
    const el = donutRef.current;
    let cancelled = false;
    let chart: ECharts | null = null;
    let ro: ResizeObserver | null = null;
    setAssetChartError(false);
    void loadECharts()
      .then((echarts) => {
        if (cancelled || !el.isConnected) return;
        chart = echarts.init(el, undefined, { renderer: "svg" });
        const tokens = readChartTokens();
        chart.setOption({
          color: tokens.palette,
          textStyle: { fontFamily: tokens.font },
          tooltip: {
            trigger: "item",
            backgroundColor: tokens.surfaceRaised,
            borderColor: tokens.rule,
            textStyle: { color: tokens.ink, fontSize: 12 },
            formatter: (params: unknown) => {
              const p = params as { name: string; value: number; percent: number };
              return `<strong>${p.name}</strong><br/>${fmtCompactInr(Number(p.value || 0), privacy)} (${p.percent}%)`;
            },
          },
          series: [
            {
              name: "Asset Mix",
              type: "pie",
              radius: ["58%", "84%"],
              center: ["50%", "50%"],
              label: { show: false },
              itemStyle: { borderColor: tokens.surfaceRaised, borderWidth: 2 },
              data: assetMix.map((s) => ({ name: s.label, value: Number(s.value) })),
            },
          ],
        });
        ro = new ResizeObserver(() => chart?.resize());
        ro.observe(el);
      })
      .catch(() => {
        // The rest of Overview stays usable if the chart chunk cannot be loaded.
        if (!cancelled) setAssetChartError(true);
      });
    return () => {
      cancelled = true;
      ro?.disconnect();
      chart?.dispose();
    };
  }, [assetMix, assetShowTable, themeKey, privacy]);
  return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Asset Mix with Center Callout & Full Tabular Legend */}
            <Card as="section" className="p-4 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-base font-semibold tracking-tight">Asset Mix</h3>
                  <p className="text-xs text-ink-muted">
                    Across {assetMix.length} asset {assetMix.length === 1 ? "class" : "classes"}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={assetShowTable}
                  onClick={() => setAssetShowTable((v) => !v)}
                >
                  {assetShowTable ? `Chart (${assetMix.length})` : "Show as table"}
                </Button>
              </div>

              {assetShowTable ? (
                <div className="overflow-auto max-h-[240px] border border-rule rounded-box" tabIndex={0}>
                  <table className="cv-ledger-table cv-ledger-table-compact">
                    <thead>
                      <tr>
                        <th>Category</th>
                        <th className="num">Value</th>
                        <th className="num">Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {assetMix.map((s) => (
                        <tr key={s.label}>
                          <td className="font-semibold">{s.label}</td>
                          <td className="num">
                            <Money value={s.value} privacy={privacy} />
                          </td>
                          <td className="num">{s.pct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-[140px_minmax(0,1fr)] gap-3 items-center my-auto">
                    <div className="relative h-[164px] w-full flex items-center justify-center">
                      <div ref={donutRef} className="w-full h-full" />
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-2">
                        <span className="text-2xs label-case tracking-wider text-ink-muted font-semibold">
                          Total
                        </span>
                        <span className="text-sm font-semibold text-ink">
                          {data.net_worth !== null ? fmtCompactInr(Number(data.net_worth), privacy) : "—"}
                        </span>
                      </div>
                    </div>
                    <div className="space-y-2 min-w-0">
                      {assetMix.map((s, idx) => (
                        <div key={s.label} className="flex items-center justify-between gap-2 text-sm min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${chartSwatches[idx % chartSwatches.length]}`}
                            />
                            <span className="truncate text-ink" title={s.label}>
                              {s.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-ink-muted font-mono-figure text-xs hidden min-[1520px]:inline">
                              {fmtCompactInr(Number(s.value), privacy)}
                            </span>
                            <span className="font-semibold w-10 text-right">{s.pct}%</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {assetChartError && (
                    <div
                      role="alert"
                      className="mt-2 flex flex-wrap items-center justify-center gap-2 text-sm text-ink-muted"
                    >
                      <span>This chart could not be loaded.</span>
                      <Button size="sm" onClick={() => window.location.reload()}>
                        Reload page
                      </Button>
                    </div>
                  )}
                </>
              )}
            </Card>

            {/* Market Cap Proportional Strip OR Sector Horizontal Bars */}
            {breakdownMode === "sector" ? (
              <LedgerChart
                title="Top Sector Exposure"
                subtitle="Look-through equity sector breakdown"
                ariaSummary="Equity breakdown by sector."
                height={200}
                headingLevel={2}
                themeKey={`${themeKey}-sector-${privacy}`}
                buildOption={sectorBarOption}
                emptyMessage="No equity sector data in this scope yet. Run Sync feeds or MF Monthly Holdings to populate sectors."
                headerExtra={
                  <SegmentedControl
                    label="Equity breakdown"
                    size="sm"
                    value={breakdownMode}
                    onValueChange={setBreakdownMode}
                    items={BREAKDOWN_ITEMS}
                  />
                }
                tableHeaders={["Sector", "Value (₹)", "Share"]}
                tableRows={sectorMix.map((s) => [
                  s.label,
                  privacy ? "₹ •••••" : Number(s.value).toLocaleString("en-IN"),
                  `${s.pct}%`,
                ])}
              />
            ) : (
              <Card as="section" className="p-4 flex flex-col justify-between">
                <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-base font-semibold tracking-tight">
                      Equity Market Cap Mix
                    </h3>
                    <p className="text-xs text-ink-muted">
                      Direct stocks &amp; equity funds
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <SegmentedControl
                      label="Equity breakdown"
                      size="sm"
                      value={breakdownMode}
                      onValueChange={setBreakdownMode}
                      items={BREAKDOWN_ITEMS}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-pressed={capShowTable}
                      onClick={() => setCapShowTable((v) => !v)}
                    >
                      {capShowTable ? `Visual (${capMix.length})` : "Show as table"}
                    </Button>
                  </div>
                </div>

                {capShowTable ? (
                  capMix.length === 0 ? (
                    renderCapEmptyState()
                  ) : (
                    <>
                      {capEmptyState?.allUnclassified && renderCapEmptyState(true)}
                      <div className="overflow-auto max-h-[220px] border border-rule rounded-box" tabIndex={0}>
                        <table className="cv-ledger-table cv-ledger-table-compact">
                          <thead>
                            <tr>
                              <th>Market Cap</th>
                              <th className="num">Value</th>
                              <th className="num">Share</th>
                            </tr>
                          </thead>
                          <tbody>
                            {capMix.map((s) => (
                              <tr key={s.label}>
                                <td className="font-semibold">{s.label}</td>
                                <td className="num">
                                  <Money value={s.value} privacy={privacy} />
                                </td>
                                <td className="num">{s.pct}%</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )
                ) : capEmptyState ? (
                  renderCapEmptyState()
                ) : (
                  <div className="space-y-4 my-auto">
                    {/* Proportional Stacked Bar */}
                    <div className="h-4 w-full rounded-full overflow-hidden flex bg-surface-track border border-rule">
                      {capMix.map((s, idx) => (
                        <div
                          key={s.label}
                          title={`${s.label}: ${s.pct}%`}
                          style={{
                            width: `${Math.max(2, Number(s.pct))}%`,
                          }}
                          className={`h-full border-r border-surface-raised last:border-r-0 ${chartSwatches[idx % chartSwatches.length]}`}
                        />
                      ))}
                    </div>

                    <div className="divide-y divide-rule">
                      {capMix.map((s, idx) => (
                        <div
                          key={s.label}
                          className="py-2 flex items-center justify-between gap-2 text-base"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2.5 h-2.5 rounded-full shrink-0 ${chartSwatches[idx % chartSwatches.length]}`}
                            />
                            <span className="font-semibold">{s.label}</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="text-sm text-ink-muted font-mono-figure">
                              {fmtCompactInr(Number(s.value), privacy)}
                            </span>
                            <span className="font-semibold w-12 text-right">{s.pct}%</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            )}
          </div>
  );
};
