import React from "react";

export function formatIndianNumber(
  num: number,
  options: { decimals?: number; compact?: boolean } = {}
): string {
  const decimals = options.decimals ?? 0;
  const abs = Math.abs(num);

  if (options.compact) {
    if (abs >= 1e7) {
      return `${(abs / 1e7).toFixed(2)} Cr`;
    }
    if (abs >= 1e5) {
      return `${(abs / 1e5).toFixed(2)} L`;
    }
  }

  return abs.toLocaleString("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export interface MoneyProps {
  value: string | number | null | undefined;
  privacy: boolean;
  compact?: boolean;
  decimals?: number;
  signed?: boolean;
  showArrow?: boolean;
  pct?: string | number | null;
  /** Let the percentage move to its own line when the amount is too wide for one line. */
  wrapPct?: boolean;
  currency?: "INR" | "USD";
  neutralZero?: boolean;
  className?: string;
}

export const Money: React.FC<MoneyProps> = ({
  value,
  privacy,
  compact = false,
  decimals = 0,
  signed = false,
  showArrow = false,
  pct,
  wrapPct = false,
  currency = "INR",
  neutralZero = false,
  className = "",
}) => {
  if (value === null || value === undefined || value === "") {
    return (
      <span
        className={`text-ink-muted whitespace-nowrap ${className}`}
        title="Price or value unavailable"
      >
        —
      </span>
    );
  }

  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) {
    return <span className={`text-ink-muted whitespace-nowrap ${className}`}>—</span>;
  }

  const symbol = currency === "USD" ? "$" : "₹";
  const isPos = num > 0.0001;
  const isNeg = num < -0.0001;
  const isZero = !isPos && !isNeg;

  const pctNum = pct !== null && pct !== undefined && pct !== "" ? Number(pct) : null;
  const pctStr =
    pctNum !== null && Number.isFinite(pctNum)
      ? ` (${pctNum > 0 ? "+" : pctNum < 0 ? "−" : ""}${Math.abs(pctNum).toFixed(1)}%)`
      : "";

  const toneClass =
    neutralZero && isZero
      ? "text-ink-muted"
      : signed
      ? isPos
        ? "text-gain"
        : isNeg
        ? "text-loss"
        : "text-ink-muted"
      : "";

  const lineClass = wrapPct ? "inline-flex flex-wrap gap-x-1.5" : "whitespace-nowrap";
  const join = (amount: string): React.ReactNode =>
    wrapPct ? (
      <>
        <span className="whitespace-nowrap">{amount}</span>{" "}
        {pctStr && <span className="whitespace-nowrap">{pctStr.trim()}</span>}
      </>
    ) : (
      amount + pctStr
    );

  const arrow = showArrow ? (isPos ? "▲ " : isNeg ? "▼ " : "") : "";

  if (privacy) {
    const privacyClass = wrapPct ? "font-mono-figure" : "inline-block font-mono-figure";
    return (
      <span
        className={`${privacyClass} ${lineClass} ${toneClass} ${className}`}
        aria-label="amount hidden"
      >
        {join(`${arrow}${symbol} •••••`)}
      </span>
    );
  }

  const signPrefix = signed ? (isPos ? "+" : isNeg ? "−" : "") : isNeg ? "−" : "";
  const formatted = formatIndianNumber(num, { decimals, compact });

  return (
    <span className={`${lineClass} ${toneClass} ${className}`}>
      {join(`${arrow}${signPrefix}${symbol}${formatted}`)}
    </span>
  );
};

export interface ReturnBadgeProps {
  kind: "TWR" | "XIRR";
  ratePct: string | null | undefined;
  annualised?: boolean;
  compact?: boolean;
  /** Why the return is missing, when it is left out on purpose (see `xirr_note`). */
  leftOutNote?: string | null;
}

export const ReturnBadge: React.FC<ReturnBadgeProps> = ({
  kind,
  ratePct,
  annualised = true,
  compact = false,
  leftOutNote = null,
}) => {
  if (ratePct === null || ratePct === undefined || ratePct === "") {
    if (leftOutNote) {
      return (
        <span
          className="text-sm text-warning whitespace-nowrap"
          title={leftOutNote}
          aria-label={`${kind} left out. ${leftOutNote}`}
        >
          Left out
        </span>
      );
    }
    return <span className="text-ink-muted whitespace-nowrap">—</span>;
  }
  const num = Number(ratePct);
  const pos = num > 0;
  const neg = num < 0;
  const tone = pos
    ? "text-gain"
    : neg
    ? "text-loss"
    : "text-ink-muted";
  const glyph = pos ? "▲ " : neg ? "▼ " : "";
  const sign = pos ? "+" : neg ? "−" : "";
  const subLabel = kind === "TWR" ? "portfolio" : "your money";

  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <span className={`font-semibold whitespace-nowrap ${tone}`}>
        {glyph}
        {sign}
        {Math.abs(num).toFixed(1)}%
        {annualised ? " p.a." : ""}
      </span>
      {!compact && (
        <span className="text-xs text-ink-muted whitespace-nowrap">
          {kind} · {subLabel}
        </span>
      )}
    </span>
  );
};
