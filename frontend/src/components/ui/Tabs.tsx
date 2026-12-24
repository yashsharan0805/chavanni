import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { themed } from "./themed";

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  /** A count shown after the label, such as the number of rows the view holds. */
  count?: number;
  disabled?: boolean;
}

export interface TabsProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  items: ReadonlyArray<TabItem<V>>;
  /** Names the set for screen readers, for example "Holdings views". */
  label: string;
  className?: string;
  /** Panels, as <TabPanel value=…>; leave out when the page draws the view itself. */
  children?: ReactNode;
}

/*
 * Views of one page (Positions, Open lots, Ledger events). The chosen view is marked with ink
 * and a rule underneath, not a filled block, so the page's one primary button stays
 * the loudest thing on screen. Arrow keys move between views.
 */
function OwnTabs<V extends string>({ value, onValueChange, items, label, className, children }: TabsProps<V>) {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => onValueChange(next as V)}
      // min-w-0 lets a row of tabs inside a flex layout scroll instead of widening the page.
      className={cx("min-w-0 max-w-full", className)}
    >
      <BaseTabs.List
        aria-label={label}
        className="relative flex max-w-full items-end gap-1 overflow-x-auto border-b border-rule [scrollbar-width:none]"
      >
        {items.map((item) => (
          <BaseTabs.Tab
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className={cx(
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap px-3 text-md text-ink-muted",
              "motion-colors hover:text-ink",
              "data-active:text-ink data-active:font-semibold data-disabled:cursor-not-allowed data-disabled:opacity-50",
              "focus-visible:outline-offset-[-2px]",
            )}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="font-mono text-xs text-ink-muted tabular-nums">{item.count}</span>
            )}
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator
          className={cx(
            "absolute bottom-[-1px] left-0 h-0.5 bg-indicator",
            "w-(--active-tab-width) translate-x-(--active-tab-left)",
            "motion-underline motion-reduce:transition-none",
          )}
        />
      </BaseTabs.List>
      {children}
    </BaseTabs.Root>
  );
}

export interface TabPanelProps {
  value: string;
  className?: string;
  children: ReactNode;
}

function OwnTabPanel({ value, className, children }: TabPanelProps) {
  return (
    <BaseTabs.Panel value={value} className={cx("focus-visible:outline-offset-4", className)}>
      {children}
    </BaseTabs.Panel>
  );
}

export const Tabs = themed("Tabs", OwnTabs);

export const TabPanel = themed("TabPanel", OwnTabPanel);
