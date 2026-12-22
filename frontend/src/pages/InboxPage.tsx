import React, { useState } from "react";
import { InboxHistoryTab } from "../components/inbox/InboxHistoryTab";
import { InboxJobsTab } from "../components/inbox/InboxJobsTab";
import { InboxStaleBanner } from "../components/inbox/InboxStaleBanner";
import { InboxUploadTab } from "../components/inbox/InboxUploadTab";
import { useInboxImport } from "../hooks/useInboxImport";
import type { InboxPageProps, InboxSubTab } from "../lib/inbox";

export type { InboxSubTab } from "../lib/inbox";

export const InboxPage: React.FC<InboxPageProps> = ({
  imports,
  jobs,
  pans,
  accounts,
  scheduledJobs = [],
  staleChips = [],
  activeSubTab,
  initialSourceKind,
  focusJob = null,
  onChangeSubTab,
  privacy,
  sampleMode = false,
  onNavigateSettings,
  onPreview,
  onRereadImport,
  onCommit,
  onBatchComplete,
  onReverseImport,
  onRunJob,
}) => {
  const s = useInboxImport({ onPreview, onRereadImport, onCommit, onBatchComplete, pans, initialSourceKind });
  const [localSubTab, setLocalSubTab] = useState<InboxSubTab>("upload");
  const subTab = activeSubTab ?? localSubTab;
  const setSubTab = (next: InboxSubTab) => {
    setLocalSubTab(next);
    onChangeSubTab?.(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[20px] font-semibold tracking-tight">Imports</h1>
        <div className="flex items-center gap-1 border border-[var(--cv-rule)] rounded-[2px] bg-[var(--cv-surface-raised)] p-1 shadow-[var(--cv-shadow-card)]">
          {(
            [
              ["upload", "Import statement"],
              ["history", `Import history (${imports.length})`],
              ["jobs", "Auto-sync & backups"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                s.setError(null);
                setSubTab(id);
              }}
              className={`px-3 py-1 rounded-[2px] text-[13px] transition-colors ${
                subTab === id
                  ? "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold"
                  : "text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <InboxStaleBanner
        staleChips={staleChips}
        subTab={subTab}
        setSubTab={setSubTab}
        onRunJob={onRunJob}
        s={s}
        sampleMode={sampleMode}
      />

      {subTab === "upload" && (
        <InboxUploadTab s={s} pans={pans} accounts={accounts} privacy={privacy} />
      )}

      {subTab === "history" && (
        <InboxHistoryTab
          s={s}
          imports={imports}
          onReverseImport={onReverseImport}
          onShowUpload={() => setSubTab("upload")}
        />
      )}

      {subTab === "jobs" && (
        <InboxJobsTab
          s={s}
          jobs={jobs}
          scheduledJobs={scheduledJobs}
          sampleMode={sampleMode}
          focusJob={focusJob}
          onNavigateSettings={onNavigateSettings}
          onRunJob={onRunJob}
        />
      )}
    </div>
  );
};
