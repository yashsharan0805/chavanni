import React from "react";
import type { Shortfall } from "../../lib/api";
import { Button, Callout } from "../ui";

export interface ShortfallNoticeProps {
  shortfalls: Shortfall[];
  message?: string | null;
  busy?: boolean;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Shown when the API refuses a manual add, edit or delete with HTTP 409 because it would create new
 * unmatched sale units. Lists the shortfall and lets the user confirm it anyway.
 */
export const ShortfallNotice: React.FC<ShortfallNoticeProps> = ({
  shortfalls,
  message,
  busy = false,
  confirmLabel = "Record anyway",
  onConfirm,
  onCancel,
}) => (
  // The warning is announced as soon as it appears; Callout announces only errors on its own.
  <div role="alert">
    <Callout
      tone="warning"
      title={message || "This would leave sales with no matching purchase on record."}
    >
      <ul className="space-y-1 text-ink">
        {shortfalls.map((s) => (
          <li key={`${s.account_id}-${s.instrument_id}-${s.trade_date}`}>
            <span className="font-semibold">{s.instrument_name}</span> · {s.account_label} ·{" "}
            <span className="font-mono-figure">{s.trade_date}</span> ·{" "}
            {Number(s.units_short).toLocaleString("en-IN", { maximumFractionDigits: 4 })} units short
          </li>
        ))}
      </ul>
      <div className="mt-2 flex items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy} onClick={onConfirm}>
          {busy ? "Saving…" : confirmLabel}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Callout>
  </div>
);
