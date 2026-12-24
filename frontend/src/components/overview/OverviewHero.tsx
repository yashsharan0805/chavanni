import { Upload, RefreshCw } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { InfoTip } from "../common/InfoTip";
import { QualityBadge } from "../common/QualityBadge";
import { Money, ReturnBadge } from "../money/Money";
import { formatDayMonth } from "../../lib/istDate";
import { fmtCompactInr, type OverviewNavigate } from "../../lib/overview";
import { maskInrText } from "../../lib/privacy";
import { Button } from "../ui";

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewHero: React.FC<{
  data: OverviewResponse;
  privacy: boolean;
  syncing: boolean;
  sampleMode?: boolean;
  onNavigate: OverviewNavigate;
  onSyncAll: () => void;
}> = ({ data, privacy, syncing, sampleMode = false, onNavigate, onSyncAll }) => {
  const dayChangeDates = data.day_change_dates ?? [];
  const benchmarkDiffPp =
    data.twr_pct !== null && data.benchmark_twr_pct !== null
      ? Number(data.twr_pct) - Number(data.benchmark_twr_pct)
      : null;
  const holdingWord = data.holdings_count === 1 ? "holding" : "holdings";
  const unknownCostValue =
    data.cost_unknown_value !== null && data.cost_unknown_value !== undefined
      ? fmtCompactInr(Number(data.cost_unknown_value), privacy)
      : null;
  const hasException = data.cost_unknown_count > 0 || data.unpriced_count > 0;

  return (
    <section className="cv-hero border-t-2 border-ink border-b border-rule pt-4 pb-4 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="font-label text-2xs label-case tracking-label text-ink-muted">
            Net worth · {data.scope_label} · {data.holdings_count} {holdingWord}
          </div>

          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 mt-1.5">
            <h1 className="font-serif-display text-4xl sm:text-5xl font-semibold tracking-tight leading-none text-ink">
              <Money value={data.net_worth} privacy={privacy} />
            </h1>
            <span className="inline-flex items-baseline gap-2 text-sm font-mono-figure">
              <span className="text-ink-muted">1D</span>
              <Money
                value={data.day_change}
                privacy={privacy}
                signed
                showArrow
                pct={data.day_change_pct}
              />
            </span>
            <QualityBadge quality={data.net_worth_quality} subject="Net worth" compact />
          </div>

          {data.holdings_count > 0 && (
            <div className="text-sm text-ink-muted mt-1.5">
              {dayChangeDates.length > 0
                ? `Priced at ${dayChangeDates.map((d) => formatDayMonth(d)).join(", ")} · day change covers ${data.day_change_holdings_count} of ${data.holdings_count}`
                : `Day change covers ${data.day_change_holdings_count} of ${data.holdings_count} ${holdingWord}`}
            </div>
          )}

          {hasException && (
            <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-accent">
              {data.cost_unknown_count > 0 && (
                <span>
                  {data.cost_unknown_count} {data.cost_unknown_count === 1 ? "holding" : "holdings"}{" "}
                  missing cost
                  {unknownCostValue ? ` — ${unknownCostValue} left out of gain and XIRR` : ""}.
                </span>
              )}
              {data.unpriced_count > 0 && (
                <span>{data.unpriced_count} without a price.</span>
              )}
              <Button variant="link" size="sm" onClick={() => onNavigate("holdings")}>
                Add cost →
              </Button>
            </div>
          )}

          {data.pending_bonus_note && (
            <p className="text-sm text-warning leading-snug mt-1.5">
              {privacy ? maskInrText(data.pending_bonus_note) : data.pending_bonus_note}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="primary" icon={<Upload />} onClick={() => onNavigate("inbox")}>
            <span>Import statements</span>
          </Button>
          <Button
            variant="secondary"
            disabled={syncing || sampleMode}
            title={sampleMode ? "Not available with sample data" : undefined}
            onClick={onSyncAll}
            icon={<RefreshCw className={syncing ? "animate-spin" : undefined} />}
          >
            <span>{syncing ? "Syncing…" : "Sync feeds"}</span>
          </Button>
          {sampleMode && (
            <span className="text-xs text-ink-muted">
              Feeds are off with sample data
            </span>
          )}
        </div>
      </div>

      <div className="cv-stats grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-t border-ink">
        <div className="py-3 sm:pr-5 border-b sm:border-b-0 border-rule sm:border-r">
          <div className="font-label text-2xs label-case tracking-label text-ink-muted">
            Invested Capital
          </div>
          <div className="text-lg min-[1560px]:text-xl font-semibold text-ink mt-1 tabular-nums">
            <Money value={data.total_invested} privacy={privacy} />
          </div>
          <div className="text-sm text-ink-muted mt-1">
            Cost basis across active lots
          </div>
        </div>

        <div className="py-3 sm:px-5 border-b sm:border-b-0 border-rule sm:border-r">
          <div className="font-label text-2xs label-case tracking-label text-ink-muted">
            Unrealized P&amp;L
          </div>
          <div className="text-lg min-[1560px]:text-xl font-semibold mt-1">
            <Money
              value={data.total_gain}
              privacy={privacy}
              signed
              showArrow
              pct={data.total_gain_pct}
              wrapPct
            />
          </div>
          <div className="text-sm text-ink-muted mt-1">
            {Number(data.total_gain ?? 0) < 0 ? "Below cost" : "Above cost"}
            {Number(data.bonus_stripping_adjustment ?? "0") > 0 && (
              <span title="Ignored bonus-stripping losses are added to tax cost; invested stays what was paid.">
                {" "}· includes{" "}
                <Money value={data.bonus_stripping_adjustment} privacy={privacy} compact /> tax
                adjustment
              </span>
            )}
          </div>
        </div>

        <div className="py-3 sm:px-5 border-b sm:border-b-0 border-rule sm:border-r">
          <div className="font-label text-2xs label-case tracking-label text-ink-muted flex items-center gap-1">
            <span>Portfolio TWR</span>
            <InfoTip term="TWR" />
          </div>
          <div className="mt-1">
            <ReturnBadge kind="TWR" ratePct={data.twr_pct} annualised={data.twr_annualised} />
          </div>
          <div className="text-sm text-ink-muted mt-1">
            {data.benchmark_twr_pct !== null ? (
              <span>
                Nifty 50: {Number(data.benchmark_twr_pct) >= 0 ? "+" : "−"}
                {Math.abs(Number(data.benchmark_twr_pct)).toFixed(1)}%
                {data.twr_annualised ? " p.a." : ""}
                {benchmarkDiffPp !== null && (
                  <>
                    {" "}·{" "}
                    <span
                      className={`font-semibold ${
                        benchmarkDiffPp >= 0 ? "text-gain" : "text-loss"
                      }`}
                    >
                      {benchmarkDiffPp >= 0 ? "+" : "−"}
                      {Math.abs(benchmarkDiffPp).toFixed(1)} pp
                    </span>
                  </>
                )}
              </span>
            ) : (
              <span>
                {data.twr_pct === null
                  ? "No return in this period to compare with Nifty 50"
                  : "Sync feeds for Nifty 50 TRI"}
              </span>
            )}
          </div>
        </div>

        <div className="py-3 sm:pl-5">
          <div className="font-label text-2xs label-case tracking-label text-ink-muted flex items-center gap-1">
            <span>Your Money (XIRR)</span>
            <InfoTip term="XIRR" />
          </div>
          <div className="mt-1">
            <ReturnBadge kind="XIRR" ratePct={data.xirr_pct} annualised={data.xirr_annualised} />
          </div>
          <div className="text-sm text-ink-muted mt-1">
            {data.xirr_multi_root_warning
              ? "Multi-root cashflows flagged"
              : data.xirr_excluded_count > 0
              ? `${data.xirr_excluded_count} of ${data.holdings_count} left out`
              : "Money-weighted"}
          </div>
        </div>
      </div>
    </section>
  );
};
