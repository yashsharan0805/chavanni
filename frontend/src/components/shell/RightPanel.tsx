import { X } from "../ui/icons";
import React, { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { IconButton } from "../ui";

const NON_MODAL_QUERY = "(min-width: 1500px)";

function useNonModalWidth(): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(NON_MODAL_QUERY).matches;
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(NON_MODAL_QUERY);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  return matches;
}

export interface RightPanelProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  returnFocusKey?: unknown;
  children: React.ReactNode;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  open,
  title,
  subtitle,
  onClose,
  returnFocusKey,
  children,
}) => {
  const panelRef = useRef<HTMLElement | null>(null);
  const nonModal = useNonModalWidth();
  useFocusTrap(open, panelRef, onClose, { nonModal, returnFocusKey });

  if (!open) return null;

  return (
    <>
      {/* Translucent click-outside backdrop in overlay mode (<1440px) */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 top-header z-(--z-scrim) bg-scrim min-[1440px]:hidden"
      />
      <aside
        ref={panelRef}
        aria-label={title}
        tabIndex={-1}
        className="cv-panel-slide fixed top-header bottom-0 right-0 z-(--z-panel) w-full sm:w-[448px] min-[1440px]:sticky min-[1440px]:top-header min-[1440px]:h-[calc(100vh-var(--spacing-header))] min-[1440px]:z-auto min-[1440px]:shrink-0 bg-surface-raised border-l border-rule-strong shadow-raised flex flex-col outline-none"
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-rule bg-surface/50 shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-snug text-ink truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="text-xs font-mono-code text-ink-muted mt-0.5 truncate">
                {subtitle}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <kbd className="cv-kbd hidden sm:inline-flex">Esc</kbd>
            <IconButton label="Close panel" variant="secondary" size="sm" onClick={onClose}>
              <X />
            </IconButton>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto scroll-pb-20 p-4">{children}</div>
      </aside>
    </>
  );
};
