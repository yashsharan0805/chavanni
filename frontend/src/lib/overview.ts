import type { NavTab } from "../components/shell/AppShell";

export const PERIODS = ["1M", "6M", "1Y", "5Y", "FY", "CY", "ALL"];

export type OverviewNavigate = (
  tab: NavTab,
  extra?: {
    panId?: string;
    instrumentId?: number;
    inboxTab?: "review" | "upload" | "history";
    settingsTab?: "family" | "system" | "extensions" | "security" | "mcp";
    inboxJob?: string | null;
  }
) => void;

export function fmtCompactInr(val: number, privacy: boolean): string {
  if (privacy) return "₹••••";
  const abs = Math.abs(val);
  const sign = val < 0 ? "−" : "";
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)}K`;
  return `${sign}₹${abs.toFixed(0)}`;
}

export function truncLabel(s: string, max = 26): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function eventTypePillClass(eventType: string): string {
  const t = eventType.toUpperCase();
  if (t === "BUY" || t === "SWITCH_IN" || t === "OPENING_LOT" || t === "SGB_ISSUE" || t === "RSU_VEST") {
    return "border-gain/40 bg-gain-soft text-gain";
  }
  if (t === "SELL" || t === "SWITCH_OUT" || t === "REDEMPTION") {
    return "border-loss/40 bg-loss-soft text-loss";
  }
  if (t === "DIVIDEND" || t === "DIVIDEND_REINVEST" || t === "INTEREST") {
    return "border-highlight/45 bg-highlight-soft text-highlight";
  }
  return "border-rule bg-surface text-ink-muted";
}

/** Swatch classes for the chart series, in order; index with idx % chartSwatches.length. */
export const chartSwatches = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5", "bg-chart-6"] as const;
