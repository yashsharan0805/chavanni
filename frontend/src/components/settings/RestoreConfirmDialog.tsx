import { AlertTriangle, RotateCcw, X } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";

export interface RestoreConfirmDialogProps {
  open: boolean;
  title: string;
  sourceName: string;
  mode: "db-only" | "bundle" | "encrypted-full";
  busy: boolean;
  error: string | null;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export const RestoreConfirmDialog: React.FC<RestoreConfirmDialogProps> = ({
  open,
  title,
  sourceName,
  mode,
  busy,
  error,
  onConfirm,
  onClose,
}) => {
  const [confirmed, setConfirmed] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) {
      setConfirmed(false);
    }
  }, [open]);

  useFocusTrap(open, dialogRef, () => {
    if (!busy) onClose();
  }, { initialFocusRef: closeBtnRef });

  if (!open) return null;

  const isFullState = mode === "bundle" || mode === "encrypted-full";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className="w-full max-w-lg rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] p-5 shadow-xl space-y-4 text-[13px] text-[var(--cv-ink)] focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="w-5 h-5 shrink-0 mt-0.5 text-[var(--cv-warning)]"
              aria-hidden="true"
            />
            <div>
              <h2 id={titleId} className="text-[16px] font-semibold leading-snug">
                {title}
              </h2>
              <p className="mt-0.5 font-mono-code text-[12px] text-[var(--cv-ink-muted)] break-all">
                {sourceName}
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close restore confirmation"
            className="p-1 rounded-[2px] text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)] disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div id={descId} className="space-y-2.5 text-[12.5px] text-[var(--cv-ink-muted)] leading-relaxed">
          <p>
            {isFullState ? (
              <>
                This will replace your current <strong className="text-[var(--cv-ink)]">database, master key, configuration, and raw statement files</strong>{" "}
                with the contents of this backup.
              </>
            ) : (
              <>
                This will replace your current <strong className="text-[var(--cv-ink)]">database</strong>{" "}
                with this backup. Your master key, <span className="font-mono-code">config.toml</span>, and raw statement files will remain unchanged.
              </>
            )}
          </p>
          <div className="rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)] px-3 py-2 text-[12px]">
            <strong className="text-[var(--cv-ink)]">Safety net:</strong> Before replacing anything,
            Chavanni saves a copy of your current data under{" "}
            <span className="font-mono-code text-[var(--cv-ink)]">backups/pre-restore/</span> so
            you can undo this restore later. Other active sessions will be signed out.
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[2px] border border-[var(--cv-error)]/60 bg-[var(--cv-error-soft)] px-3 py-2 text-[12px] text-[var(--cv-error)] break-words"
          >
            {error}
          </div>
        )}

        <label className="flex items-start gap-2.5 cursor-pointer select-none rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] px-3 py-2.5">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={busy}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--cv-accent)]"
          />
          <span className="text-[12.5px] text-[var(--cv-ink)] leading-snug">
            I understand this will replace my current data with{" "}
            <span className="font-mono-code">{sourceName}</span>.
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12.5px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!confirmed || busy}
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12.5px] font-semibold disabled:opacity-50"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
            <span>{busy ? "Restoring…" : "Restore backup"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
