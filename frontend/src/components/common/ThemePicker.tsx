import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check, Palette, TriangleAlert } from "../ui/icons";
import { useEffect, useId, useRef } from "react";
import { setTheme, setThemeMode, useTheme } from "../../theme/store";
import { MODES, THEMES, themeName, type ResolvedMode, type ThemeId } from "../../theme/themes";
import { Button, Callout, Popover, SegmentedControl, cx, type ButtonVariant } from "../ui";

/**
 * A few pieces of the app in miniature, drawn with the theme's own values: its page, a card with a
 * figure in its title face, its chart line and its main button. It can't fall out of date.
 */
function ThemePreview({ theme, mode }: { theme: ThemeId; mode: ResolvedMode }) {
  return (
    <span
      aria-hidden="true"
      data-look={theme}
      data-theme={mode}
      className="flex h-20 overflow-hidden rounded-item border border-rule-strong bg-surface"
    >
      <span className="flex w-4 shrink-0 flex-col items-center gap-1 border-r border-rule bg-rail pt-2">
        <span className="h-0.5 w-2 bg-indicator" />
        <span className="h-0.5 w-2 bg-rule-strong" />
        <span className="h-0.5 w-2 bg-rule-strong" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col p-1.5">
        <span className="flex min-h-0 flex-1 flex-col justify-between rounded-card border border-rule bg-surface-raised px-2 py-1.5 shadow-card">
          <span className="flex items-center justify-between gap-1">
            <span className="font-display text-base font-semibold leading-none whitespace-nowrap text-ink">₹4.5 Cr</span>
            <span className="primary-finish h-3 w-6 shrink-0 rounded-(--cv-radius-control) border" />
          </span>
          <svg viewBox="0 0 96 24" preserveAspectRatio="none" className="h-6 w-full">
            <path
              d="M0 17 L16 15 L32 16 L48 10 L64 12 L80 6 L96 7"
              fill="none"
              strokeWidth="1.25"
              strokeDasharray="3 2.5"
              vectorEffect="non-scaling-stroke"
              className="stroke-chart-compare"
            />
            <path
              d="M0 21 L16 19 L32 13 L48 14 L64 7 L80 8 L96 2"
              fill="none"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              className="stroke-chart-main"
            />
          </svg>
        </span>
      </span>
    </span>
  );
}

// A theme with its own components rebuilds the popover around this picker, which would drop the
// keyboard focus. It outlives the rebuild here, so the arrow keys carry on from the chosen theme.
let refocus = false;

/** Light or dark, then the theme. Every choice takes effect at once and is saved on this device. */
export function ThemePicker({ columns = "two" }: { columns?: "two" | "wide" }) {
  const { theme, mode, resolved, failed } = useTheme();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed) refocus = false;
    if (!refocus) return;
    // After the popover's own focus move, which happens a frame after it mounts.
    const timer = window.setTimeout(() => {
      refocus = false;
      list.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [theme, failed]);
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label="Light or dark"
        size="sm"
        value={mode}
        onValueChange={setThemeMode}
        items={MODES}
        fill
      />
      {/* Always here, so a screen reader hears the message when it arrives. */}
      <div role="status" className="contents">
        {failed && (
          <Callout
            tone="warning"
            action={
              <Button size="sm" onClick={() => setTheme(failed)}>
                Try again
              </Button>
            }
          >
            {themeName(failed)} couldn't be loaded. Still using {themeName(theme)}.
          </Callout>
        )}
      </div>
      <RadioGroup
        ref={list}
        aria-label="Theme"
        value={theme}
        onValueChange={(next) => {
          refocus = true;
          setTheme(next as ThemeId);
        }}
        className={cx("grid grid-cols-2 gap-2", columns === "wide" && "sm:grid-cols-3 lg:grid-cols-4")}
      >
        {THEMES.map((t) => (
          <Radio.Root
            key={t.id}
            value={t.id}
            aria-labelledby={`${id}-${t.id}`}
            aria-describedby={`${id}-${t.id}-about`}
            className={cx(
              "group flex cursor-pointer flex-col gap-1.5 rounded-box border border-rule p-1.5 text-left motion-colors",
              "hover:border-rule-control hover:bg-surface-hover",
              "data-checked:border-accent data-checked:bg-accent-soft",
            )}
          >
            <ThemePreview theme={t.id} mode={resolved} />
            <span className="px-0.5 pb-0.5">
              <span className="flex items-center justify-between gap-1">
                <span id={`${id}-${t.id}`} className="text-sm font-semibold text-ink">
                  {t.name}
                </span>
                <Radio.Indicator className="text-accent">
                  <Check aria-hidden className="size-3.5" />
                </Radio.Indicator>
              </span>
              <span id={`${id}-${t.id}-about`} className="block text-xs text-ink-muted">
                {t.description}
              </span>
            </span>
          </Radio.Root>
        ))}
      </RadioGroup>
    </div>
  );
}

/** The button that opens the picker, for the top bar and the sign-in screen. */
export function ThemeMenu({ variant = "ghost", className }: { variant?: ButtonVariant; className?: string }) {
  const { theme, mode, failed } = useTheme();
  const problem = failed && `${themeName(failed)} couldn't be loaded`;
  return (
    <Popover
      title="Theme"
      align="end"
      // Scrolls on a short screen; otherwise a message inside makes it too tall and it jumps aside.
      className="w-88! max-h-[calc(100dvh-var(--spacing-header)-1rem)] overflow-y-auto"
      trigger={
        <Button
          variant={variant}
          size="sm"
          icon={problem ? <TriangleAlert className="text-warning" /> : <Palette />}
          title={problem || "Change the theme"}
          aria-label={`Theme: ${themeName(theme)}, ${mode}${problem ? `. ${problem}` : ""}`}
          className={className}
        >
          <span className="hidden sm:inline">Theme</span>
        </Button>
      }
    >
      <ThemePicker />
    </Popover>
  );
}
