import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge needs the system's own scale names, so that `text-ink-muted` (a colour) and
// `text-sm` (a size) don't knock each other out, and a later `w-32` replaces a component's `w-full`.
const merge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        "surface", "rail", "surface-raised", "surface-sunken", "surface-hover", "surface-track", "ink",
        "ink-muted", "rule", "rule-strong", "rule-control", "rule-button", "primary", "primary-hover",
        "primary-edge", "primary-ink", "button", "button-hover", "accent", "accent-hover", "accent-ink",
        "accent-soft", "indicator", "focus", "check", "check-edge", "check-ink", "highlight",
        "highlight-soft", "gain", "gain-soft", "loss", "loss-soft", "loss-ink", "warning",
        "warning-ink", "warning-soft", "error", "error-soft", "scrim", "chart-main", "chart-compare",
        "chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6", "brand",
        "brand-ink", "brand-ink-muted", "brand-ink-subtle", "brand-line", "brand-icon", "seal", "seal-ring",
        "seal-ink",
      ],
      font: ["sans", "display", "mono", "label"],
      text: ["2xs", "xs", "sm", "base", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl"],
      radius: ["control", "field", "card", "box", "popup", "item", "track", "badge", "check", "swatch", "full"],
      shadow: ["card", "button", "raised", "overlay", "ring", "mark", "edge", "thumb"],
    },
  },
});

/** Joins class names, skipping empty ones; when two set the same property, the later one wins. */
export function cx(...parts: Array<string | string[] | false | null | undefined>): string {
  return merge(parts.flat().filter(Boolean).join(" "));
}

/**
 * Base UI passes `className` either as a string or as a function of the component's state.
 * This keeps the component's own classes and appends the caller's in both cases.
 */
export function mergeClassName<State>(
  base: string | ((state: State) => string),
  extra: string | ((state: State) => string) | undefined,
): string | ((state: State) => string) {
  if (!extra && typeof base === "string") return base;
  return (state: State) =>
    cx(
      typeof base === "function" ? base(state) : base,
      typeof extra === "function" ? extra(state) : extra,
    );
}
