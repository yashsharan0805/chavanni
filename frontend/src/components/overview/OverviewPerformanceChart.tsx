import React, { useMemo, useState } from "react";
import type { components } from "../../api/schema";
import { LedgerChart } from "../../charts/LedgerChart";
import { buildHeroChartOption } from "../../lib/overviewCharts";
import { PERIODS } from "../../lib/overview";
import { SegmentedControl } from "../ui";

const PERIOD_ITEMS = PERIODS.map((p) => ({ value: p, label: p }));
const PERF_MODE_ITEMS = [
  { value: "twr", label: "Returns vs Nifty 50" },
  { value: "wealth", label: "Wealth Growth (₹)" },
] as const;

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewPerformanceChart: React.FC<{
  series: OverviewResponse["twr_series"];
  selectedPeriod: string;
  onSelectPeriod: (period: string) => void;
  themeKey: string;
  privacy: boolean;
}> = ({ series, selectedPeriod, onSelectPeriod, themeKey, privacy }) => {
  const [perfMode, setPerfMode] = useState<"twr" | "wealth">("twr");
  const heroChartOption = useMemo(
    () => buildHeroChartOption(series, perfMode, privacy),
    [series, perfMode, privacy]
  );
  return (
          <LedgerChart
            title={
              perfMode === "twr"
                ? "Time-Weighted Return vs Nifty 50 TRI"
                : "Portfolio Growth vs Net Invested"
            }
            subtitle={`Period: ${selectedPeriod} · Daily mark-to-market replay`}
            ariaSummary="Chart comparing portfolio performance against Nifty 50 TRI and invested capital."
            height={265}
            headingLevel={2}
            themeKey={`${themeKey}-${perfMode}-${privacy}-${selectedPeriod}`}
            buildOption={heroChartOption}
            headerExtra={
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  label="Chart period"
                  size="sm"
                  value={selectedPeriod}
                  onValueChange={onSelectPeriod}
                  items={PERIOD_ITEMS}
                />

                <SegmentedControl
                  label="Chart measure"
                  size="sm"
                  value={perfMode}
                  onValueChange={setPerfMode}
                  items={PERF_MODE_ITEMS}
                />
              </div>
            }
            tableHeaders={["Date", "Portfolio Value (₹)", "Invested (₹)", "TWR %", "Nifty 50 %"]}
            tableRows={series.map((p) => [
              p.as_of,
              privacy ? "₹ •••••" : Number(p.portfolio_value).toLocaleString("en-IN"),
              privacy ? "₹ •••••" : Number(p.invested).toLocaleString("en-IN"),
              p.twr_pct !== null ? `${p.twr_pct}%` : "—",
              p.benchmark_pct !== null ? `${p.benchmark_pct}%` : "—",
            ])}
          />
  );
};
