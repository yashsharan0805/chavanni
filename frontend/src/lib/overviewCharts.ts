import type { components } from "../api/schema";
import type { ChartTokens } from "../charts/theme";
import { fmtCompactInr, truncLabel } from "./overview";

type OverviewResponse = components["schemas"]["OverviewResponse"];

export function buildHeroChartOption(
  series: OverviewResponse["twr_series"],
  perfMode: "twr" | "wealth",
  privacy: boolean
) {
  return (tokens: ChartTokens) => {
    const areaGrad = {
      type: "linear" as const,
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: tokens.areaFrom },
        { offset: 1, color: tokens.areaTo },
      ],
    };

    if (perfMode === "wealth") {
      return {
        tooltip: {
          trigger: "axis" as const,
          backgroundColor: tokens.surfaceRaised,
          borderColor: tokens.rule,
          textStyle: { color: tokens.ink, fontSize: 12 },
          valueFormatter: (val: unknown) =>
            typeof val === "number" ? fmtCompactInr(val, privacy) : String(val ?? "—"),
        },
        legend: {
          top: 0,
          right: 0,
          textStyle: { color: tokens.inkMuted, fontSize: 11 },
        },
        grid: { left: 68, right: 16, top: 32, bottom: 26 },
        xAxis: {
          type: "category" as const,
          data: series.map((p) => p.as_of),
          axisLine: { lineStyle: { color: tokens.rule } },
          axisLabel: { color: tokens.inkMuted, fontSize: 11 },
        },
        yAxis: {
          type: "value" as const,
          axisLabel: {
            color: tokens.inkMuted,
            fontSize: 11,
            formatter: (v: number) => fmtCompactInr(v, privacy),
          },
          splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
        },
        series: [
          {
            name: "Portfolio Value",
            type: "line" as const,
            smooth: false,
            showSymbol: false,
            lineStyle: { color: tokens.main, width: 2.2 },
            itemStyle: { color: tokens.main },
            areaStyle: { color: areaGrad },
            data: series.map((p) => Number(p.portfolio_value)),
          },
          {
            name: "Net Invested",
            type: "line" as const,
            smooth: false,
            showSymbol: false,
            lineStyle: { color: tokens.inkMuted, width: 1.6, type: "dashed" as const },
            itemStyle: { color: tokens.inkMuted },
            data: series.map((p) => Number(p.invested)),
          },
        ],
      };
    }

    return {
      tooltip: {
        trigger: "axis" as const,
        backgroundColor: tokens.surfaceRaised,
        borderColor: tokens.rule,
        textStyle: { color: tokens.ink, fontSize: 12 },
        valueFormatter: (val: unknown) =>
          typeof val === "number"
            ? `${val >= 0 ? "+" : "−"}${Math.abs(val).toFixed(1)}%`
            : "—",
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: tokens.inkMuted, fontSize: 11 },
      },
      grid: { left: 52, right: 16, top: 32, bottom: 26 },
      xAxis: {
        type: "category" as const,
        data: series.map((p) => p.as_of),
        axisLine: { lineStyle: { color: tokens.rule } },
        axisLabel: { color: tokens.inkMuted, fontSize: 11 },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: { color: tokens.inkMuted, fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
      },
      series: [
        {
          name: "Portfolio TWR",
          type: "line" as const,
          smooth: false,
          showSymbol: false,
          lineStyle: { color: tokens.main, width: 2.4 },
          itemStyle: { color: tokens.main },
          areaStyle: { color: areaGrad },
          data: series.map((p) => (p.twr_pct !== null ? Number(p.twr_pct) : null)),
        },
        {
          name: "Nifty 50 TRI",
          type: "line" as const,
          smooth: false,
          connectNulls: true,
          showSymbol: false,
          lineStyle: { color: tokens.compare, width: 1.8, type: "dashed" as const },
          itemStyle: { color: tokens.compare },
          data: series.map((p) => (p.benchmark_pct !== null ? Number(p.benchmark_pct) : null)),
        },
      ],
    };
  };
}

export function buildSectorBarOption(
  sectorMix: NonNullable<OverviewResponse["sector_mix"]>,
  privacy: boolean
) {
  return (tokens: ChartTokens) => {
    const rows = [...sectorMix].reverse();
    return {
      tooltip: {
        trigger: "axis" as const,
        backgroundColor: tokens.surfaceRaised,
        borderColor: tokens.rule,
        textStyle: { color: tokens.ink, fontSize: 12 },
        formatter: (params: unknown) => {
          const arr = params as Array<{ name: string; value: number }>;
          const p = arr[0];
          if (!p) return "";
          const found = sectorMix.find((s) => s.label === p.name);
          return `<strong>${found?.label || p.name}</strong><br/>${p.value}% (${fmtCompactInr(Number(found?.value || 0), privacy)})`;
        },
      },
      grid: { left: 132, right: 38, top: 6, bottom: 20 },
      xAxis: {
        type: "value" as const,
        axisLabel: { color: tokens.inkMuted, fontSize: 10, formatter: "{value}%" },
        splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
      },
      yAxis: {
        type: "category" as const,
        data: rows.map((s) => truncLabel(s.label, 20)),
        axisLine: { lineStyle: { color: tokens.rule } },
        axisLabel: { color: tokens.ink, fontSize: 11 },
      },
      series: [
        {
          name: "Sector Weight %",
          type: "bar" as const,
          barMaxWidth: 14,
          itemStyle: { color: tokens.main, borderRadius: [0, 4, 4, 0] },
          label: {
            show: true,
            position: "right" as const,
            color: tokens.inkMuted,
            fontSize: 10,
            formatter: "{c}%",
          },
          data: rows.map((s) => Number(s.pct)),
        },
      ],
    };
  };
}

export function buildMonthlyCashflowOption(
  monthlyCfs: NonNullable<OverviewResponse["monthly_cashflows"]>,
  privacy: boolean
) {
  return (tokens: ChartTokens) => ({
  tooltip: {
    trigger: "axis" as const,
    backgroundColor: tokens.surfaceRaised,
    borderColor: tokens.rule,
    textStyle: { color: tokens.ink, fontSize: 12 },
    valueFormatter: (val: unknown) =>
      typeof val === "number" ? fmtCompactInr(Math.abs(val), privacy) : "—",
  },
  legend: {
    top: 0,
    right: 0,
    textStyle: { color: tokens.inkMuted, fontSize: 11 },
  },
  grid: { left: 62, right: 12, top: 28, bottom: 24 },
  xAxis: {
    type: "category" as const,
    data: monthlyCfs.map((m) => (m.unclear ? `${m.label} *` : m.label)),
    axisLine: { lineStyle: { color: tokens.rule } },
    axisLabel: { color: tokens.inkMuted, fontSize: 10 },
  },
  yAxis: {
    type: "value" as const,
    axisLabel: {
      color: tokens.inkMuted,
      fontSize: 10,
      formatter: (v: number) => fmtCompactInr(v, privacy),
    },
    splitLine: { lineStyle: { color: tokens.rule, type: "dashed" as const } },
  },
  series: [
    {
      name: "Inflows",
      type: "bar" as const,
      stack: "cf",
      barMaxWidth: 16,
      itemStyle: { color: tokens.gain, borderRadius: [3, 3, 0, 0] },
      data: monthlyCfs.map((m) => Number(m.inflow)),
    },
    {
      name: "Outflows",
      type: "bar" as const,
      stack: "cf",
      barMaxWidth: 16,
      itemStyle: { color: tokens.loss, borderRadius: [0, 0, 3, 3] },
      data: monthlyCfs.map((m) => -Number(m.outflow)),
    },
  ],
  });
}
