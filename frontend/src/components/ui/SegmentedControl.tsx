import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { themed } from "./themed";

export interface SegmentItem<V extends string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  items: ReadonlyArray<SegmentItem<V>>;
  /** Names the choice for screen readers, for example "Period" or "Show holdings". */
  label: string;
  size?: "sm" | "md";
  /** Takes the full width, with segments of equal size. */
  fill?: boolean;
  className?: string;
}

/*
 * One choice from a few that filter or reshape what is shown (All / In profit / In loss,
 * 1M / 6M / 1Y). The chosen segment is a raised sheet with ink text; colour is kept for actions.
 * Exactly one segment is always chosen.
 */
function OwnSegmentedControl<V extends string>({
  value,
  onValueChange,
  items,
  label,
  size = "md",
  fill,
  className,
}: SegmentedControlProps<V>) {
  return (
    <ToggleGroup
      value={[value]}
      onValueChange={(next) => {
        // Pressing the chosen segment again would leave nothing chosen; keep it.
        if (next.length > 0) onValueChange(next[next.length - 1] as V);
      }}
      aria-label={label}
      className={cx(
        "inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-track border border-rule bg-surface-track p-0.5 [scrollbar-width:none]",
        fill && "flex w-full *:flex-1",
        className,
      )}
    >
      {items.map((item) => (
        <Toggle
          key={item.value}
          value={item.value}
          disabled={item.disabled}
          className={cx(
            "inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-item text-ink-muted",
            size === "sm" ? "h-6 px-2 text-sm" : "h-7 px-2.5 text-base",
            "motion-colors hover:text-ink",
            "data-pressed:bg-surface-raised data-pressed:text-ink data-pressed:font-semibold",
            "data-pressed:shadow-ring",
            "data-disabled:cursor-not-allowed data-disabled:opacity-50",
          )}
        >
          {item.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export const SegmentedControl = themed("SegmentedControl", OwnSegmentedControl);
