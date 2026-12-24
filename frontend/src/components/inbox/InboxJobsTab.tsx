import { Play } from "../ui/icons";
import React, { useEffect, useRef } from "react";
import { jobScheduleText } from "../../lib/cron";
import { formatIst } from "../../lib/istDate";
import { JOB_LIST, type JobRunDto, type ScheduledJobDto } from "../../lib/inbox";
import type { InboxImportState } from "../../hooks/useInboxImport";
import { InboxErrorBanner } from "./InboxErrorBanner";
import { Badge, Button, Callout, Card } from "../ui";

export const InboxJobsTab: React.FC<{
  s: InboxImportState;
  jobs: JobRunDto[];
  scheduledJobs: ScheduledJobDto[];
  sampleMode?: boolean;
  focusJob?: string | null;
  onNavigateSettings?: () => void;
  onRunJob: (jobName: string) => Promise<void>;
}> = ({
  s,
  jobs,
  scheduledJobs,
  sampleMode = false,
  focusJob = null,
  onNavigateSettings,
  onRunJob,
}) => {
  const { error, setError, runningJob, setRunningJob } = s;
  const scheduledByName = new Map(scheduledJobs.map((j) => [j.job_name, j]));
  const focusedJob = focusJob ? JOB_LIST.find((j) => j.name === focusJob) : undefined;
  const jobRefs = useRef<Record<string, HTMLDivElement | null>>({});
  useEffect(() => {
    if (!focusJob) return;
    const el = jobRefs.current[focusJob];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focusJob]);
  return (
    <div className="space-y-4">
      <InboxErrorBanner error={error} />
          <Card className="p-3 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
            <span>
              Want to pause or customize recurring schedules? Configure cron timers live without
              restarting.
            </span>
            {onNavigateSettings && (
              <Button variant="link" size="sm" onClick={onNavigateSettings}>
                Configure schedules in Settings →
              </Button>
            )}
          </Card>
          {focusedJob && (
            <div role="status">
              <Callout>
                Run <strong className="font-semibold">{focusedJob.label}</strong> below to fix the
                item you opened.
              </Callout>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {JOB_LIST.map((j) => {
              const sched = scheduledByName.get(j.name);
              const schedule = j.onDemand
                ? "On demand"
                : sched
                ? jobScheduleText(sched.enabled, sched.cron)
                : "Schedule unavailable";
              return (
                <Card
                  key={j.name}
                  ref={(el) => {
                    jobRefs.current[j.name] = el;
                  }}
                  data-job={j.name}
                  className={`p-4 flex flex-col justify-between gap-3 ${
                    focusJob === j.name
                      ? "border-accent ring-2 ring-accent/30"
                      : ""
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="font-semibold text-md">{j.label}</div>
                      {focusJob === j.name && (
                        <Badge tone="accent">Needed for this fix</Badge>
                      )}
                    </div>
                    <div className="text-sm text-ink-muted mt-0.5">
                      Schedule: {schedule} · Zero API cost
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Play />}
                      disabled={runningJob !== null || (sampleMode && j.name !== "backup")}
                      title={sampleMode && j.name !== "backup" ? "Not available with sample data" : undefined}
                      onClick={async () => {
                        setError(null);
                        setRunningJob(j.name);
                        try {
                          await onRunJob(j.name);
                        } catch (err) {
                          const message =
                            err instanceof Error ? err.message : `Job ${j.name} failed`;
                          setError(
                            message.toLowerCase().includes("already running")
                              ? "That job is already running in the background. Wait for it to finish, then refresh."
                              : message
                          );
                        } finally {
                          setRunningJob(null);
                        }
                      }}
                    >
                      {runningJob === j.name ? "Running…" : "Run now"}
                    </Button>
                    {sampleMode && j.name !== "backup" && (
                      <span className="text-xs text-ink-muted">Not available with sample data</span>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold">Recent job runs</h2>
            {jobs.length === 0 ? (
              <Card className="p-5 text-center text-base text-ink-muted leading-relaxed">
                No sync or backup runs yet. Use Run now above, or let the scheduler run them at the
                times set in Settings.
              </Card>
            ) : (
            <Card className="overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Summary / Error</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((r) => (
                    <tr key={r.id}>
                      <td className="font-mono-code font-semibold">{r.job_name}</td>
                      <td>
                        <Badge
                          tone={
                            r.status === "ok" ? "gain" : r.status === "failed" ? "error" : "neutral"
                          }
                        >
                          {r.status}
                        </Badge>
                      </td>
                      <td className="font-mono-figure text-sm whitespace-nowrap">
                        {formatIst(r.started_at, { seconds: true })}
                      </td>
                      <td className="font-mono-figure text-xs text-ink-muted max-w-90 truncate">
                        {r.error || r.summary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            )}
          </section>
    </div>
  );
};
