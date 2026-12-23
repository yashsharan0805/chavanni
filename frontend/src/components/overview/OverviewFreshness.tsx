import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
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
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px]">
        <button
          type="button"
          onClick={() => setFreshnessExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 min-h-[24px] py-1 text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)] font-mono-code text-[10px] uppercase tracking-[0.08em]"
        >
          <span>
            {staleChips.length === 0
              ? `All ${data.freshness_chips.length} feeds fresh`
              : `${freshCount}/${data.freshness_chips.length} feeds fresh`}
          </span>
          {freshnessExpanded ? (
            <ChevronUp className="w-3 h-3" />
          ) : (
            <ChevronDown className="w-3 h-3" />
          )}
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
            className="inline-flex items-center gap-1.5 min-h-[24px] py-1 text-left text-[var(--cv-warning)] text-[11.5px] font-semibold hover:underline underline-offset-2"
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2 border-t border-b border-[var(--cv-rule)] text-[11px]">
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
                  ? "text-[var(--cv-warning)] font-semibold"
                  : "text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
              }`}
            >
              {chip.stale ? (
                <AlertTriangle className="w-3 h-3" />
              ) : (
                <span className="w-1.5 h-1.5 bg-[var(--cv-gain)]" aria-hidden="true" />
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
