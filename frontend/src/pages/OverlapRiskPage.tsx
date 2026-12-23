import { AlertTriangle, RefreshCw, Upload } from "lucide-react";
import React, { useMemo, useState } from "react";
import type { components } from "../api/schema";
import { LedgerChart } from "../charts/LedgerChart";
import { EmptyState } from "../components/common/EmptyState";
import { InfoTip } from "../components/common/InfoTip";
import { QualityBadge } from "../components/common/QualityBadge";
import { Money } from "../components/money/Money";
import { FundLookThroughTable } from "../components/overlap/FundLookThroughTable";
import { OverlapMatrix } from "../components/overlap/OverlapMatrix";
import { PlanAuditTable } from "../components/overlap/PlanAuditTable";
import { UncoveredHoldingsTable } from "../components/overlap/UncoveredHoldingsTable";
import { UnderlyingStocksTable } from "../components/overlap/UnderlyingStocksTable";

type LookThroughResponse = components["schemas"]["LookThroughResponse"];

export interface OverlapRiskPageProps {
  data: LookThroughResponse;
  privacy: boolean;
  sampleMode?: boolean;
  themeKey: string;
  onRunJob?: (jobName: string) => Promise<void>;
}

export const OverlapRiskPage: React.FC<OverlapRiskPageProps> = ({
  data,
  privacy,
  sampleMode = false,
  themeKey,
  onRunJob,
}) => {
  const [syncingMf, setSyncingMf] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const sectorOption = useMemo(
    () => (tokens: ReturnType<typeof import("../charts/theme").readChartTokens>) => {
      const top = data.sector_allocation.slice(0, 8).reverse();
      return {
        tooltip: {
          trigger: "axis" as const,
          backgroundColor: tokens.surfaceRaised,
          borderColor: tokens.rule,
          textStyle: { color: tokens.ink, fontSize: 12 },
        },
        grid: { left: 138, right: 38, top: 10, bottom: 24 },
        xAxis: {
          type: "value" as const,
          axisLabel: { color: tokens.inkMuted, fontSize: 11, formatter: "{value}%" },
          splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
        },
        yAxis: {
          type: "category" as const,
          data: top.map((s) => s.label),
          axisLabel: { color: tokens.ink, fontSize: 11 },
        },
        series: [
          {
            type: "bar" as const,
            data: top.map((s) => Number(s.pct)),
            itemStyle: { color: tokens.accent, borderRadius: [0, 4, 4, 0] },
            barMaxWidth: 18,
          },
        ],
      };
    },
    [data.sector_allocation]
  );

  const capOption = useMemo(
    () => (tokens: ReturnType<typeof import("../charts/theme").readChartTokens>) => {
      const slices = data.market_cap_allocation.slice().reverse();
      return {
        tooltip: {
          trigger: "axis" as const,
          backgroundColor: tokens.surfaceRaised,
          borderColor: tokens.rule,
          textStyle: { color: tokens.ink, fontSize: 12 },
        },
        grid: { left: 110, right: 38, top: 10, bottom: 24 },
        xAxis: {
          type: "value" as const,
          axisLabel: { color: tokens.inkMuted, fontSize: 11, formatter: "{value}%" },
          splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
        },
        yAxis: {
          type: "category" as const,
          data: slices.map((s) => s.label),
          axisLabel: { color: tokens.ink, fontSize: 11 },
        },
        series: [
          {
            type: "bar" as const,
            data: slices.map((s) => Number(s.pct)),
            itemStyle: { color: tokens.gold, borderRadius: [0, 4, 4, 0] },
            barMaxWidth: 20,
          },
        ],
      };
    },
    [data.market_cap_allocation]
  );

  const effNum = data.effective_stocks ? Number(data.effective_stocks) : null;
  const effHealth =
    effNum === null
      ? null
      : effNum < 10
      ? { label: "Concentrated", cls: "text-[var(--cv-warning)] bg-[var(--cv-warning-soft)]" }
      : effNum <= 20
      ? { label: "Moderate", cls: "text-[var(--cv-accent)] bg-[var(--cv-accent-soft)]" }
      : { label: "Diversified", cls: "text-[var(--cv-gain)] bg-[var(--cv-gain-soft)]" };

  const top10Num =
    data.top_10_concentration_pct !== null ? Number(data.top_10_concentration_pct) : null;
  const feeDragNum = Number(data.estimated_annual_commission_drag || 0);
  const coverageKnown = data.total_value !== null && data.coverage_pct !== null;
  const unpricedUncovered = data.uncovered_holdings.filter((u) => u.value === null).length;
  const mfNoDisclosure = data.uncovered_holdings.filter(
    (u) => u.kind === "mutual_fund" && u.reason_code === "no_disclosure"
  );
  const nothingToLookThrough =
    data.total_value === null &&
    data.funds.length === 0 &&
    data.uncovered_holdings.length === 0 &&
    data.underlying_stocks.length === 0;

  if (nothingToLookThrough) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight">
            Look-through
          </h1>
          <p className="text-[13px] text-[var(--cv-ink-muted)]">
            Direct shares plus ETF and fund disclosures under SEBI Feb-2026 overlap rules.
          </p>
        </div>
        <EmptyState
          title="Nothing to look through yet"
          action={
            <a
              href="#inbox"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[13px] font-semibold"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import statements</span>
            </a>
          }
        >
          <p>
            Once you hold shares, ETFs or mutual funds, this page will show which companies they
            really hold, how much of your portfolio is covered by fund disclosures, the pairwise
            overlap between your funds, sector and market-cap mix, and Regular vs Direct plan fee
            drag.
          </p>
          <p className="mt-2">
            Import a statement or add a holding, then sync fund disclosures from Settings → Sync &amp; Backups.
          </p>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight">
          Look-through
        </h1>
        <p className="text-[13px] text-[var(--cv-ink-muted)]">
          Direct shares plus ETF and fund disclosures under SEBI Feb-2026 overlap rules.
        </p>
      </div>

      {/* Coverage headline: what is in the base, what is covered, what is not */}
      <section className="cv-card p-4 space-y-3" aria-label="Look-through coverage">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--cv-ink-muted)]">
              Look-through coverage
            </div>
            <div className="text-[20px] font-semibold flex flex-wrap items-center gap-2">
              {coverageKnown ? (
                <>
                  <span>
                    Covers <Money value={data.covered_value} privacy={privacy} decimals={2} /> of{" "}
                    <Money value={data.total_value} privacy={privacy} decimals={2} /> (
                    {data.coverage_pct}%)
                  </span>
                  <QualityBadge
                    quality={data.coverage_quality}
                    subject="Look-through coverage"
                    compact
                  />
                </>
              ) : (
                <>
                  <span>Coverage unavailable</span>
                  <QualityBadge
                    quality={data.coverage_quality}
                    subject="Look-through coverage"
                    compact
                  />
                </>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
            <div>
              <span className="text-[var(--cv-ink-muted)]">Covered </span>
              <span className="font-semibold">
                <Money
                  value={coverageKnown ? data.covered_value : null}
                  privacy={privacy}
                  decimals={2}
                />
              </span>
            </div>
            <div>
              <span className="text-[var(--cv-ink-muted)]">Not in shares </span>
              <span className="font-semibold">
                <Money
                  value={coverageKnown ? data.not_in_shares_value : null}
                  privacy={privacy}
                  decimals={2}
                />
              </span>
            </div>
            <div>
              <span className="text-[var(--cv-ink-muted)]">Uncovered </span>
              <span className="font-semibold">
                <Money
                  value={coverageKnown ? data.uncovered_value : null}
                  privacy={privacy}
                  decimals={2}
                />
              </span>
              {unpricedUncovered > 0 && (
                <span className="text-[var(--cv-ink-muted)]">
                  {" "}+ {unpricedUncovered} with no price (value unknown)
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="space-y-1 text-[11.5px] text-[var(--cv-ink-muted)] leading-relaxed">
          <p>{data.base_description}</p>
          <p>{data.coverage_description}</p>
          <p>Company percentages below are shares of {data.stock_pct_base}.</p>
        </div>
      </section>

      {/* Headline Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="cv-card p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--cv-ink-muted)]">
            Covered Value
          </div>
          <div className="text-[20px] font-semibold">
            <Money
              value={coverageKnown ? data.covered_value : null}
              privacy={privacy}
              decimals={2}
            />
          </div>
          <div className="text-[11px] text-[var(--cv-ink-muted)]">
            Direct shares + fund share rows
          </div>
        </div>

        <div className="cv-card p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--cv-ink-muted)] flex items-center gap-1">
            <span>Effective Stocks (1 / Σw²)</span>
            <InfoTip term="EFFECTIVE_STOCKS" />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[20px] font-semibold">{data.effective_stocks ?? "—"}</span>
            {effHealth && (
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${effHealth.cls}`}>
                {effHealth.label}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[var(--cv-ink-muted)]">
            {data.underlying_stocks.length} company exposures
          </div>
        </div>

        <div className="cv-card p-4 space-y-1.5">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--cv-ink-muted)]">
            Top-10 Concentration
          </div>
          <div className="text-[20px] font-semibold">
            {top10Num !== null ? `${data.top_10_concentration_pct}%` : "—"}
          </div>
          {top10Num !== null && (
            <div className="h-1.5 rounded-full bg-[var(--cv-surface-sunken)] overflow-hidden">
              <div
                className={`h-full ${
                  top10Num >= 75 ? "bg-[var(--cv-warning)]" : "bg-[var(--cv-accent)]"
                }`}
                style={{ width: `${Math.min(100, top10Num)}%` }}
              />
            </div>
          )}
          <div className="text-[11px] text-[var(--cv-ink-muted)]">Of company exposure</div>
        </div>

        <div className="cv-card p-4 space-y-1">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--cv-ink-muted)]">
            Regular-plan fee drag / yr
          </div>
          {feeDragNum > 0 ? (
            <>
              <div className="text-[20px] font-semibold text-[var(--cv-warning)]">
                <Money value={data.estimated_annual_commission_drag} privacy={privacy} />
              </div>
              <div className="text-[11px] text-[var(--cv-ink-muted)]">
                Switching to Direct saves this
              </div>
            </>
          ) : (
            <>
              <div className="text-[20px] font-semibold text-[var(--cv-gain)]">
                ₹0 · All Direct ✓
              </div>
              <div className="text-[11px] text-[var(--cv-ink-muted)]">
                No plan commission drag
              </div>
            </>
          )}
        </div>
      </div>

      <UncoveredHoldingsTable data={data} privacy={privacy} />

      {data.funds.length > 0 && <FundLookThroughTable data={data} privacy={privacy} />}

      {/* Sector & Market-Cap Horizontal Bars */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <LedgerChart
          title="Look-through Sector Exposure"
          ariaSummary="Horizontal bar chart of look-through company sector exposure."
          height={235}
          headingLevel={2}
          themeKey={themeKey}
          buildOption={sectorOption}
          tableHeaders={["Sector", "Value (₹)", "Weight %"]}
          tableRows={data.sector_allocation.map((s) => [
            s.label,
            privacy ? "₹ •••••" : Number(s.value).toLocaleString("en-IN"),
            `${s.pct}%`,
          ])}
        />
        <LedgerChart
          title="Market Cap Allocation"
          ariaSummary="Horizontal bar chart of Large, Mid, and Small cap split."
          height={235}
          headingLevel={2}
          themeKey={themeKey}
          buildOption={capOption}
          tableHeaders={["Market Cap", "Value (₹)", "Weight %"]}
          tableRows={data.market_cap_allocation.map((s) => [
            s.label,
            privacy ? "₹ •••••" : Number(s.value).toLocaleString("en-IN"),
            `${s.pct}%`,
          ])}
        />
      </div>

      {/* Empty-disclosures prompt when user holds MFs whose disclosures haven't been synced */}
      {mfNoDisclosure.length > 0 && (
        <div className="cv-card p-4 border-[var(--cv-warning)]/60 bg-[var(--cv-warning-soft)] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--cv-warning)]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Mutual fund portfolio disclosures not yet synced</span>
            </div>
            <p className="text-[12px] text-[var(--cv-ink)] leading-relaxed">
              {mfNoDisclosure.length} mutual fund scheme
              {mfNoDisclosure.length === 1 ? "" : "s"}{" "}
              {mfNoDisclosure.length === 1 ? "has" : "have"} no monthly underlying stock disclosure
              yet—so their values are listed as uncovered and not spread over companies.
            </p>
            {syncError && (
              <p className="text-[12px] text-[var(--cv-error)] font-semibold">{syncError}</p>
            )}
          </div>
          {onRunJob && (
            <div className="flex flex-col items-end gap-1 shrink-0">
              <button
                type="button"
                disabled={syncingMf || sampleMode}
                title={sampleMode ? "Not available with sample data" : undefined}
                onClick={async () => {
                  setSyncError(null);
                  setSyncingMf(true);
                  try {
                    await onRunJob("sync-mf-portfolios");
                  } catch (err) {
                    setSyncError(
                      err instanceof Error ? err.message : "Failed to sync MF portfolio holdings"
                    );
                  } finally {
                    setSyncingMf(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12px] font-semibold disabled:opacity-60 shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingMf ? "animate-spin" : ""}`} />
                <span>{syncingMf ? "Syncing MF Holdings…" : "Sync MF Holdings Now"}</span>
              </button>
              {sampleMode && (
                <span className="text-[11px] text-[var(--cv-ink-muted)]">
                  Not available with sample data
                </span>
              )}
            </div>
          )}
        </div>
      )}

      <OverlapMatrix data={data} />

      <UnderlyingStocksTable data={data} privacy={privacy} />

      <PlanAuditTable data={data} privacy={privacy} />
    </div>
  );
};
