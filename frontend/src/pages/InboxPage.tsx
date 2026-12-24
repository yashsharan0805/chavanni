import React, { Suspense, useState } from "react";
import { InboxHistoryTab } from "../components/inbox/InboxHistoryTab";
import { InboxStaleBanner } from "../components/inbox/InboxStaleBanner";
import { InboxUploadTab } from "../components/inbox/InboxUploadTab";
import { Tabs } from "../components/ui";
import { useInboxImport } from "../hooks/useInboxImport";
import type { InboxPageProps, InboxSubTab } from "../lib/inbox";

export type { InboxSubTab } from "../lib/inbox";

const InboxReviewTab = React.lazy(() => import("../components/inbox/InboxReviewTab"));
const InboxAlertsTab = React.lazy(() => import("../components/inbox/InboxAlertsTab"));

export const InboxPage: React.FC<InboxPageProps> = ({
  imports,
  pans,
  accounts,
  staleChips = [],
  activeSubTab,
  initialSourceKind,
  pendingReviewCount = 0,
  reviewQueueVersion = "",
  activeAlertCount = 0,
  alertsVersion = "",
  onChangeSubTab,
  onReviewMutated,
  onQueueStatus,
  onAlertsStatus,
  privacy,
  sampleMode = false,
  onPreview,
  onRereadImport,
  onCommit,
  onBatchComplete,
  onReverseImport,
  onRunJob,
}) => {
  const s = useInboxImport({ onPreview, onRereadImport, onCommit, onBatchComplete, pans, initialSourceKind });
  const [localSubTab, setLocalSubTab] = useState<InboxSubTab>(
    pendingReviewCount > 0 ? "review" : activeAlertCount > 0 ? "alerts" : "upload"
  );
  const subTab = activeSubTab ?? localSubTab;
  const setSubTab = (next: InboxSubTab) => {
    setLocalSubTab(next);
    onChangeSubTab?.(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Inbox</h1>
        <Tabs
          label="Inbox views"
          value={subTab}
          onValueChange={(next) => {
            s.setError(null);
            setSubTab(next);
          }}
          items={[
            { value: "review", label: pendingReviewCount > 0 ? `To review (${pendingReviewCount})` : "To review" },
            { value: "alerts", label: activeAlertCount > 0 ? `Alerts (${activeAlertCount})` : "Alerts" },
            { value: "upload", label: "Import" },
            { value: "history", label: `History (${imports.length})` },
          ]}
        />
      </div>

      <InboxStaleBanner
        staleChips={staleChips}
        subTab={subTab}
        setSubTab={setSubTab}
        onRunJob={onRunJob}
        s={s}
        sampleMode={sampleMode}
      />

      {subTab === "review" && (
        <Suspense
          fallback={
            <div className="cv-card p-6 text-base text-ink-muted">
              Loading review queue…
            </div>
          }
        >
          <InboxReviewTab
            pans={pans}
            privacy={privacy}
            reviewQueueVersion={reviewQueueVersion}
            onMutated={onReviewMutated}
            onQueueStatus={onQueueStatus}
          />
        </Suspense>
      )}

      {subTab === "alerts" && (
        <Suspense
          fallback={
            <div className="cv-card p-6 text-base text-ink-muted">
              Loading alerts…
            </div>
          }
        >
          <InboxAlertsTab
            privacy={privacy}
            sampleMode={sampleMode}
            alertsVersion={alertsVersion}
            onAlertsStatus={onAlertsStatus}
          />
        </Suspense>
      )}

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
    </div>
  );
};
