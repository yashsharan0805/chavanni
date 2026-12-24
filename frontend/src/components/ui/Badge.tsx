import type { ComponentPropsWithoutRef } from "react";
import { cx } from "./cx";
import { themed } from "./themed";

export type Tone = "neutral" | "accent" | "gain" | "loss" | "warning" | "highlight" | "error";

const soft: Record<Tone, string> = {
  neutral: "bg-surface-sunken text-ink-muted border-rule",
  accent: "bg-accent-soft text-accent border-accent/30",
  gain: "bg-gain-soft text-gain border-gain/30",
  loss: "bg-loss-soft text-loss border-loss/30",
  warning: "bg-warning-soft text-warning border-warning/40",
  highlight: "bg-highlight-soft text-highlight border-highlight/40",
  error: "bg-error-soft text-error border-error/40",
};

const outline: Record<Tone, string> = {
  neutral: "text-ink-muted border-rule-strong",
  accent: "text-accent border-accent/60",
  gain: "text-gain border-gain/60",
  loss: "text-loss border-loss/60",
  warning: "text-warning border-warning/60",
  highlight: "text-highlight border-highlight/60",
  error: "text-error border-error/60",
};

export interface BadgeProps extends ComponentPropsWithoutRef<"span"> {
  tone?: Tone;
  variant?: "soft" | "outline";
  /** The theme's small label face, for codes and statuses such as "s.112A" or "TIER I". */
  mono?: boolean;
  /** The theme's label case in the text face, for a heading tag such as "GETTING STARTED". */
  caps?: boolean;
  /** Monospace in its own case, for names the user must match exactly, such as a file's column headers. */
  code?: boolean;
}

/** A short label beside a value: a status, a tax section, "Locked", "Regular". Never a button. */
function OwnBadge({ tone = "neutral", variant = "soft", mono, caps, code, className, ...rest }: BadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 h-5 px-1.5 rounded-badge border whitespace-nowrap align-middle [&_svg]:size-3",
        code
          ? "font-mono text-xs normal-case tracking-normal"
          : mono
          ? "font-label text-2xs label-case tracking-wide"
          : cx("text-xs font-semibold", caps ? "label-case tracking-wider" : "normal-case tracking-normal"),
        variant === "soft" ? soft[tone] : outline[tone],
        className,
      )}
      {...rest}
    />
  );
}

export const Badge = themed("Badge", OwnBadge);
