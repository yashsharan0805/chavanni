import { AlertTriangle, ChevronDown, ChevronUp } from "../ui/icons";
import React, { useState } from "react";
import type { components } from "../../api/schema";
import { lastCheckedLabel, pricesAsOfLabel } from "../../lib/istDate";
import type { OverviewNavigate } from "../../lib/overview";

export const OverviewFreshness: React.FC<{
  data: components["schemas"]["OverviewResponse"];
  onNavigate: OverviewNavigate;
}> = ({ data, onNavigate }) => {
  const [freshnessExpanded, setFreshnessExpanded] = useState(false);
  const staleChips = data.freshness_chips.filter((c) => c.stale);
  const freshCount = data.freshness_chips.length - staleChips.length;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {/* A label that opens the feed list, so it reads as the section's eyebrow, not a button. */}
        <button
          type="button"
          aria-expanded={freshnessExpanded}
          onClick={() => setFreshnessExpanded((v) => !v)}
          className="cv-eyebrow inline-flex h-6 items-center gap-1 motion-colors hover:text-ink"
        >
          <span>
            {staleChips.length === 0
              ? `All ${data.freshness_chips.length} feeds fresh`
              : `${freshCount}/${data.freshness_chips.length} feeds fresh`}
          </span>
          {freshnessExpanded ? <ChevronUp aria-hidden className="size-3.5" /> : <ChevronDown aria-hidden className="size-3.5" />}
        </button>

        {staleChips.map((chip) => (
          <button
            key={chip.source_kind}
            type="button"
            onClick={() =>
              chip.source_kind.startsWith("sync-")
                ? onNavigate("settings", { settingsTab: "system", inboxJob: chip.source_kind })
                : onNavigate("inbox", { inboxTab: "upload" })
            }
            className="inline-flex items-center gap-1.5 min-h-[24px] py-1 text-left text-warning text-sm font-semibold hover:underline underline-offset-2"
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>
              {chip.source_kind.startsWith("sync-")
                ? `${chip.label} · ${pricesAsOfLabel(chip.last_date)} · ${lastCheckedLabel(chip.last_checked_at)}`
                : `${chip.label} · ${chip.age_days !== null ? `${chip.age_days} days old` : "never"}`}{" "}
              · Update →
            </span>
          </button>
        ))}
      </div>

      {freshnessExpanded && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2 border-t border-b border-rule text-xs">
          {data.freshness_chips.map((chip) => (
            <button
              key={chip.source_kind}
              type="button"
              onClick={() =>
                chip.source_kind.startsWith("sync-")
                  ? onNavigate("settings", { settingsTab: "system", inboxJob: chip.source_kind })
                  : onNavigate("inbox", { inboxTab: "upload" })
              }
              className={`inline-flex items-center gap-1.5 text-left ${
                chip.stale
                  ? "text-warning font-semibold"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {chip.stale ? (
                <AlertTriangle className="w-3 h-3" />
              ) : (
                <span className="w-1.5 h-1.5 bg-gain" aria-hidden="true" />
              )}
              <span>
                {chip.source_kind.startsWith("sync-")
                  ? `${chip.label} · ${pricesAsOfLabel(chip.last_date)} · ${lastCheckedLabel(chip.last_checked_at)}`
                  : `${chip.label} · ${chip.age_days !== null ? `${chip.age_days} days` : "never"}`}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
