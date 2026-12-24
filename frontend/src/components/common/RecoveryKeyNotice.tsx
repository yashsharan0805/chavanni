import { Check, Copy, ShieldCheck } from "../ui/icons";
import React, { useEffect, useRef, useState } from "react";
import { Button } from "../ui";

export interface RecoveryKeyNoticeProps {
  recoveryKey: string;
  title: string;
  description?: string;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
  /** Heading level matching the surrounding page (Security tab uses h2 directly under page h1). */
  titleLevel?: "h2" | "h3";
}

/**
 * One-time recovery key panel, shared by Settings' manual key creation and the initial key
 * returned when the first passkey is registered. The key lives only in component props/state.
 */
export const RecoveryKeyNotice: React.FC<RecoveryKeyNoticeProps> = ({
  recoveryKey,
  title,
  description,
  onDismiss,
  dismissLabel = "I have saved it",
  className = "",
  titleLevel = "h3",
}) => {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const Heading = titleLevel;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    setCopied(false);
    setCopyFailed(false);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [recoveryKey]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopied(true);
      setCopyFailed(false);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable on plain HTTP; tell the user to copy by hand.
      setCopied(false);
      setCopyFailed(true);
    }
  };

  return (
    <section
      aria-label="Recovery key"
      className={`p-4 rounded-box border border-gain bg-gain-soft space-y-3 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Heading className="flex items-start gap-2 text-base font-semibold text-gain">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{title}</span>
          </Heading>
          {description && (
            <p className="text-sm leading-relaxed text-ink-muted">{description}</p>
          )}
        </div>
        {onDismiss && (
          <Button variant="secondary" size="sm" onClick={onDismiss}>
            {dismissLabel}
          </Button>
        )}
      </div>
      <div className="flex flex-col sm:flex-row sm:items-stretch gap-2">
        <div className="min-w-0 flex-1 font-mono-code text-md p-2.5 rounded-box bg-surface-raised border border-rule select-all break-all text-center sm:text-left">
          {recoveryKey}
        </div>
        <Button
          variant="secondary"
          aria-label={copied ? "Copied recovery key" : "Copy recovery key"}
          onClick={handleCopy}
          icon={copied ? <Check className="text-gain" aria-hidden="true" /> : <Copy aria-hidden="true" />}
          className="sm:h-auto"
        >
          <span>{copied ? "Copied recovery key" : "Copy recovery key"}</span>
        </Button>
      </div>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied recovery key" : ""}
      </span>
      {copyFailed && (
        <p role="status" className="text-xs text-warning">
          Couldn&apos;t copy automatically — select the key and copy it by hand.
        </p>
      )}
    </section>
  );
};
