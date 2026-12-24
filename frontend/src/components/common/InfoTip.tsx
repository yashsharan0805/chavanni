import { Popover as BasePopover } from "@base-ui/react/popover";
import { HelpCircle } from "../ui/icons";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getTopFocusTrapRoot } from "../../hooks/useFocusTrap";
import { useTheme } from "../../theme/store";
import { cx } from "../ui/cx";
import { popupClass } from "../ui/Select";

export const GLOSSARY = {
  TWR: {
    term: "TWR (Time-Weighted Return)",
    explanation:
      "Return ignoring deposit and withdrawal timing. Compare directly with Nifty 50 TRI.",
  },
  XIRR: {
    term: "XIRR (Extended Internal Rate of Return)",
    explanation:
      "Annualised return on your money, weighted by the dates and amounts of each cashflow.",
  },
  SEC_112A: {
    term: "Equity LTCG (s.112A / s.198)",
    explanation:
      "Long-term equity gains. Rate and yearly exemption follow the selected financial year.",
  },
  SEC_111A: {
    term: "Equity STCG (s.111A / s.196)",
    explanation:
      "Short-term equity gains. Rate follows the sale date and financial year.",
  },
  SEC_50AA: {
    term: "Specified funds (s.50AA / s.76)",
    explanation:
      "Debt and specified-fund gains follow the dated tax table. Later purchases are taxed at slab rate.",
  },
  GRANDFATHERING: {
    term: "31 Jan 2018 Grandfathering",
    explanation:
      "Equity bought before 1 Feb 2018 may use 31 Jan 2018 FMV as cost (capped at sale price). Not applied to post-split shares or to losses (not verified).",
  },
  EFFECTIVE_STOCKS: {
    term: "Effective Stocks (1 / Σw²)",
    explanation:
      "1 / Σw² of true equity exposure. Five stocks holding 80% score low; higher is more diversified.",
  },
  SEBI_OVERLAP: {
    term: "SEBI Feb-2026 Pairwise Overlap",
    explanation:
      "Σ min(wA, wB) across shared equity stocks, excluding hedged/arbitrage positions. Above 40% is heavy overlap.",
  },
  INTRADAY_SPECULATIVE: {
    term: "Speculative / intraday (not verified)",
    explanation:
      "Same-day buy and sell of the same share or ETF in one account is speculative business income, not capital gains (1961 Act s.43(5), s.73; 2025 Act s.66(31), s.113). Matching before FIFO is not prescribed, so this is not verified. Taxed at slab rates and left out of the capital-gains estimate; a speculation loss offsets only speculation profit.",
  },
  IFOS: {
    term: "Income from Other Sources",
    explanation:
      "Dividends, SGB interest and taxable EPF interest (> ₹2.5 L/yr employee contribution) are taxed at slab rates under Other Sources. Pre-1 Apr 2020 dividends follow that year's rules.",
  },
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;

export interface InfoTipProps {
  term?: GlossaryKey;
  label?: string;
  explanation?: string;
  /** Optional link to the screen that fixes the issue being explained. */
  linkPath?: string | null;
  linkLabel?: string | null;
  /** Accessible name for the trigger button (for example "Explain Net worth: Incomplete"). */
  ariaLabel?: string;
  /** Move inside the app without a reload (keeps PAN scope and privacy mode). */
  onNavigate?: (path: string) => void;
  children?: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** The next focusable control after `trigger` in page order, never anything inside `tip`. */
function focusAfter(trigger: HTMLButtonElement, tip: HTMLElement | null): void {
  // Inside a modal panel the popover is a portal outside the trap, so stay within the panel and
  // wrap there instead of handing focus to an element the trap would reject.
  const trapRoot = getTopFocusTrapRoot();
  const scope: ParentNode = trapRoot && trapRoot.contains(trigger) ? trapRoot : document;
  const candidates = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => {
      if (tip?.contains(el)) return false;
      // Base UI's invisible focus guards around the trigger and the popover are not page controls.
      if (el.hasAttribute("data-base-ui-focus-guard")) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return (
        el.tabIndex >= 0 &&
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden"
      );
    }
  );
  const index = candidates.indexOf(trigger);
  if (index < 0) {
    (document.activeElement as HTMLElement | null)?.blur();
    return;
  }
  const next = candidates[index + 1] ?? candidates[0];
  if (next) next.focus();
  else (document.activeElement as HTMLElement | null)?.blur();
}

// Only one explanation popover is open at a time (tabbing to one and hovering another must not
// show both). Each open popover registers how to close itself here.
const openInfoTips = new Map<string, () => void>();

// The look of the design system's Popover (components/ui/Overlay.tsx). The popup itself doesn't
// scroll: the title and the fix link stay in view and only the explanation scrolls, so the popup
// overrides the list scrolling that popupClass carries.
const tipLayout =
  "flex w-72 max-w-[calc(100vw-16px)] flex-col !overflow-hidden text-left leading-relaxed";
const tipClass = cx(popupClass, tipLayout, "p-3 text-sm");

/**
 * Accessible hover, focus and tap popover explaining Indian finance & tax terminology, on Base UI's
 * Popover.
 *
 * Base UI draws the popover on the page body and keeps it inside the window, so a scrolling table,
 * a narrow screen or a short window never cuts it off. Opening is decided here: hovering the badge
 * or its button, keyboard focus and a click open it, and a second tap closes it. It closes on
 * Escape, on a press elsewhere, when focus leaves it, and when its button scrolls out of sight.
 */
export const InfoTip: React.FC<InfoTipProps> = ({
  term,
  label,
  explanation,
  linkPath = null,
  linkLabel = null,
  ariaLabel,
  onNavigate,
  children,
}) => {
  const { kit } = useTheme();
  const [open, setOpen] = useState(false);
  const [bodyScrolls, setBodyScrolls] = useState(false);
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const positionerRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLSpanElement | null>(null);
  const bodyObserverRef = useRef<ResizeObserver | null>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  // Set when a tap starts on an open popover's button: focus and click follow the same tap, so the
  // click alone can't tell an opening tap from a closing one.
  const closingTapRef = useRef(false);
  // Set before focus returns to the trigger after Escape; the focus handler must not reopen it.
  const skipFocusOpenRef = useRef(false);
  const cancelHide = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };
  const scheduleHide = () => {
    cancelHide();
    // A small delay lets a mouse user cross the gap from the badge to the fix link in the popup.
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setOpen(false);
    }, 150);
  };
  useEffect(() => cancelHide, []);
  const tipId = useId();
  const triggerId = useId();

  useEffect(() => {
    if (!open) return;
    for (const [id, close] of openInfoTips) {
      if (id !== tipId) close();
    }
    openInfoTips.set(tipId, () => setOpen(false));
    return () => {
      openInfoTips.delete(tipId);
    };
  }, [open, tipId]);

  const entry = term ? GLOSSARY[term] : undefined;
  const title = label || entry?.term || "";
  const body = explanation || entry?.explanation || "";

  // An explanation taller than the room it gets scrolls. Then it takes keyboard focus and the
  // pointer, so its text can be scrolled; one with a fix link takes the pointer so the link works.
  const checkBodyScrolls = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    setBodyScrolls(el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth);
  }, []);
  const setBodyElement = useCallback(
    (el: HTMLSpanElement | null) => {
      bodyObserverRef.current?.disconnect();
      bodyObserverRef.current = null;
      bodyRef.current = el;
      if (!el) return;
      checkBodyScrolls();
      // The room is known only once Base UI has placed the popup, so check again when it changes.
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(checkBodyScrolls);
        observer.observe(el);
        bodyObserverRef.current = observer;
      }
    },
    [checkBodyScrolls]
  );
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(checkBodyScrolls);
    return () => window.cancelAnimationFrame(frame);
  }, [open, title, body, linkPath, linkLabel, checkBodyScrolls]);
  const interactive = !!linkPath || bodyScrolls;

  useEffect(() => {
    if (!open) return;
    // Base UI keeps the popup beside its button; this closes it once the button is out of sight.
    const follow = () => {
      const button = buttonRef.current;
      if (!button) return;
      const { left, top, width, height } = button.getBoundingClientRect();
      const cx = left + width / 2;
      const cy = top + height / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
        setOpen(false);
        return;
      }
      // Ignore the popover itself when checking what covers the button: when a tiny window makes
      // the popover cover its own button it may stay open, but a sticky/fixed bar between them
      // means the button has scrolled out of sight and the popover must close.
      const shown = document
        .elementsFromPoint(cx, cy)
        .find((el) => !positionerRef.current?.contains(el));
      if (!shown || !button.contains(shown)) setOpen(false);
      else checkBodyScrolls();
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open, checkBodyScrolls]);

  useEffect(() => {
    if (!open) return;
    // Capture on the window runs before the drawer's own Escape handler (and Base UI's), so one
    // press closes only the popover.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      const wasInLink = !!tipRef.current?.contains(document.activeElement);
      if (wasInLink) skipFocusOpenRef.current = true;
      setOpen(false);
      if (wasInLink) buttonRef.current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  // Base UI asks to close on a press elsewhere and when focus leaves; opening is decided here.
  const handleOpenChange = (next: boolean, details: BasePopover.Root.ChangeEventDetails) => {
    if (next || details.reason === "trigger-press") {
      // The button's own click handler opens it, and tells an opening tap from a closing one.
      details.cancel();
      return;
    }
    if (details.reason === "outside-press") {
      const event = details.event as PointerEvent;
      const target = event.target as Node | null;
      // A mouse press on the badge text beside the button keeps it open, as hovering it does.
      if (event.pointerType === "mouse" && target && wrapperRef.current?.contains(target)) {
        details.cancel();
        return;
      }
    }
    cancelHide();
    setOpen(false);
  };

  return (
    <BasePopover.Root open={open} onOpenChange={handleOpenChange} triggerId={triggerId}>
      <span
        ref={wrapperRef}
        className="relative inline-flex items-center gap-1 align-middle"
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") {
            cancelHide();
            setOpen(true);
          }
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") scheduleHide();
        }}
      >
        {children}
        <BasePopover.Trigger
          id={triggerId}
          ref={buttonRef}
          aria-label={ariaLabel || (title ? `Explain ${title}` : "More information")}
          aria-describedby={open ? tipId : undefined}
          onFocus={() => {
            if (skipFocusOpenRef.current) {
              skipFocusOpenRef.current = false;
              return;
            }
            cancelHide();
            setOpen(true);
          }}
          onBlur={(e) => {
            if (e.relatedTarget && tipRef.current?.contains(e.relatedTarget as Node)) return;
            scheduleHide();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Tab" || !open) return;
            if (!e.shiftKey && linkPath && linkRef.current) {
              e.preventDefault();
              linkRef.current.focus();
              return;
            }
            if (!e.shiftKey && bodyScrolls && bodyRef.current) {
              e.preventDefault();
              bodyRef.current.focus();
              return;
            }
            // Leaving the button: close first, so the browser moves focus on in page order rather
            // than through Base UI's guards into the popover.
            cancelHide();
            flushSync(() => setOpen(false));
          }}
          onPointerDown={(e) => {
            closingTapRef.current = open && e.pointerType !== "mouse";
          }}
          onClick={(e) => {
            e.stopPropagation();
            cancelHide();
            setOpen(!closingTapRef.current);
            closingTapRef.current = false;
          }}
          className="inline-flex items-center justify-center text-ink-muted hover:text-accent rounded-full p-0.5 motion-colors"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </BasePopover.Trigger>
      </span>
      <BasePopover.Portal>
        <BasePopover.Positioner
          ref={positionerRef}
          side="top"
          sideOffset={6}
          collisionPadding={8}
          // With nothing to press or scroll, the pointer passes through to the page underneath.
          className={cx("z-(--z-popover)", !interactive && "pointer-events-none")}
        >
          <BasePopover.Popup
            ref={tipRef}
            id={tipId}
            role="tooltip"
            initialFocus={false}
            finalFocus={false}
            onMouseDown={(e) => e.preventDefault()}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") cancelHide();
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") scheduleHide();
            }}
            onClick={(e) => {
              // A popover this tall covers its own button, so the second tap lands here. A click
              // on the text's own scrollbar must not close it.
              e.stopPropagation();
              const target = e.target as HTMLElement;
              if (target.closest("a")) return;
              const scroller = bodyRef.current;
              let inScrollbar = false;
              if (scroller) {
                const rect = scroller.getBoundingClientRect();
                // Overlay scrollbars take no layout width, so treat the outer strip as the bar.
                const nearRight = e.clientX >= rect.right - 18;
                const nearBottom = e.clientY >= rect.bottom - 18;
                inScrollbar =
                  (scroller.scrollHeight > scroller.clientHeight && nearRight) ||
                  (scroller.scrollWidth > scroller.clientWidth && nearBottom);
              }
              if (inScrollbar) return;
              setOpen(false);
            }}
            className={kit ? cx(kit.surface.popover, tipLayout) : tipClass}
          >
            {title && (
              <span className="mb-1 block shrink-0 text-sm font-semibold text-ink">{title}</span>
            )}
            <span
              ref={setBodyElement}
              data-infotip-body=""
              tabIndex={bodyScrolls ? 0 : -1}
              onKeyDown={(e) => {
                if (e.key !== "Tab") return;
                e.preventDefault();
                if (e.shiftKey) {
                  buttonRef.current?.focus();
                } else if (linkPath && linkRef.current) {
                  linkRef.current.focus();
                } else {
                  focusAfter(buttonRef.current as HTMLButtonElement, tipRef.current);
                }
              }}
              className="block min-h-0 overflow-y-auto text-ink-muted whitespace-pre-line"
            >
              {body}
            </span>
            {linkPath && (
              <a
                ref={linkRef}
                href={linkPath}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onNavigate) {
                    e.preventDefault();
                    setOpen(false);
                    onNavigate(linkPath);
                  }
                }}
                onBlur={(e) => {
                  const next = e.relatedTarget as Node | null;
                  if (next && (wrapperRef.current?.contains(next) || tipRef.current?.contains(next))) {
                    return;
                  }
                  scheduleHide();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    skipFocusOpenRef.current = true;
                    setOpen(false);
                    buttonRef.current?.focus();
                  } else if (e.key === "Tab" && e.shiftKey) {
                    e.preventDefault();
                    buttonRef.current?.focus();
                  } else if (e.key === "Tab" && !e.shiftKey) {
                    e.preventDefault();
                    focusAfter(buttonRef.current as HTMLButtonElement, tipRef.current);
                  }
                }}
                className="mt-1.5 inline-block shrink-0 self-start text-sm font-semibold text-accent hover:underline"
              >
                {linkLabel || "Open the fix"} →
              </a>
            )}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
};
