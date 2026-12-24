import { Play } from "../ui/icons";
import React from "react";
import { lastCheckedLabel, pricesAsOfLabel } from "../../lib/istDate";
import type { FreshnessChipDto, InboxSubTab } from "../../lib/inbox";
import type { InboxImportState } from "../../hooks/useInboxImport";
import { Button, Callout } from "../ui";

export const InboxStaleBanner: React.FC<{
  staleChips: FreshnessChipDto[];
  subTab: InboxSubTab;
  setSubTab: (next: InboxSubTab) => void;
  onRunJob: (jobName: string) => Promise<void>;
  s: InboxImportState;
  sampleMode?: boolean;
}> = ({ staleChips, subTab, setSubTab, onRunJob, s, sampleMode = false }) => {
  const { setError, runningJob, setRunningJob } = s;
  if (staleChips.length === 0) return null;
  return (
        <div role="status">
          <Callout
            tone="warning"
            title={
              <span>
                {staleChips.length} source{staleChips.length === 1 ? "" : "s"} need attention
              </span>
            }
          >
          <ul className="mt-1 space-y-1.5 text-sm">
            {staleChips.map((chip) => {
              const isFeed = chip.source_kind.startsWith("sync-");
              const ageLabel = isFeed
                ? `${pricesAsOfLabel(chip.last_date)}, ${lastCheckedLabel(chip.last_checked_at).toLowerCase()}`
                : chip.age_days !== null
                  ? `${chip.age_days}d old`
                  : "never synced";
              return (
                <li
                  key={chip.source_kind}
                  className="flex flex-wrap items-center justify-between gap-2 text-ink"
                >
                  <span>
                    <strong className="font-semibold">{chip.label}</strong> ({ageLabel}) —{" "}
                    {isFeed
                      ? "Run feed sync to fetch latest prices."
                      : "Upload an updated statement below to refresh."}
                  </span>
                  {isFeed ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Play />}
                      disabled={runningJob !== null || sampleMode}
                      title={sampleMode ? "Not available with sample data" : undefined}
                      onClick={async () => {
                        setError(null);
                        setRunningJob(chip.source_kind);
                        try {
                          await onRunJob(chip.source_kind);
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : `Job ${chip.source_kind} failed`
                          );
                        } finally {
                          setRunningJob(null);
                        }
                      }}
                    >
                      {runningJob === chip.source_kind ? "Syncing…" : "Sync now"}
                    </Button>
                  ) : (
                    subTab !== "upload" && (
                      <Button variant="link" size="sm" onClick={() => setSubTab("upload")}>
                        Go to upload →
                      </Button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          </Callout>
        </div>
  );
};
