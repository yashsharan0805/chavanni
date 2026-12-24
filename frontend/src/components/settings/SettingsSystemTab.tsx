import { Clock, Play, RotateCcw } from "../ui/icons";
import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { Badge, Button, Card, Field, Input, Select, Switch } from "../ui";
import { BrokerRecipesCard } from "./BrokerRecipesCard";
import { DatabaseBackupCard } from "./DatabaseBackupCard";
import { DiagnosticsCard } from "./DiagnosticsCard";
import { SavedColumnMappingsCard } from "./SavedColumnMappingsCard";
import { FullBackupCard } from "./FullBackupCard";
import { SecondBackupCard } from "./SecondBackupCard";
import { StatementFilesCard } from "./StatementFilesCard";
import { SettingsThemeCard } from "./SettingsThemeCard";
import { CRON_PRESETS } from "../../lib/cron";
import { formatDayMonth, formatIst, formatIstDate } from "../../lib/istDate";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type PreferencesUpdateResponse = components["schemas"]["PreferencesUpdateResponse"];
type RestoreResponse = components["schemas"]["RestoreResponse"];

const STALENESS_DEFAULTS: Record<string, string> = {
  staleness_cas_days: "35",
  staleness_broker_days: "35",
  staleness_nav_days: "3",
  staleness_bhavcopy_days: "4",
  staleness_chavanni_csv_days: "90",
  staleness_mf_portfolios_days: "40",
};

export const SettingsSystemTab: React.FC<{
  summary: SettingsSummaryResponse | null;
  sampleMode?: boolean;
  launchMode?: "start" | "web";
  prefDraft: Record<string, string>;
  setPrefDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  cronDraft: Record<string, string>;
  setCronDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  schedBusyJob: string | null;
  setSchedBusyJob: React.Dispatch<React.SetStateAction<string | null>>;
  onUpdatePreferences: (prefs: Record<string, string>, confirmBackupSecondDir?: boolean) => Promise<PreferencesUpdateResponse>;
  onUpdateSchedule: (jobName: string, enabled: boolean, cron: string) => Promise<void>;
  onRunJob: (jobName: string) => Promise<unknown>;
  onRestoreIgnoredInstrument: (instrumentId: number) => Promise<void>;
  onRunBackup: () => Promise<void>;
  onRefresh?: () => Promise<void>;
  onResetNotes: () => Promise<void>;
  onRestored?: (res: RestoreResponse) => Promise<void> | void;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  summary,
  sampleMode = false,
  launchMode = "web",
  prefDraft,
  setPrefDraft,
  cronDraft,
  setCronDraft,
  schedBusyJob,
  setSchedBusyJob,
  onUpdatePreferences,
  onUpdateSchedule,
  onRunJob,
  onRestoreIgnoredInstrument,
  onRunBackup,
  onRefresh = async () => {},
  onResetNotes,
  onRestored,
  setErrMsg,
  setStatusMsg,
}) => {
  const [backfillStart, setBackfillStart] = useState("");
  const [backfillEnd, setBackfillEnd] = useState("");
  const [backfillBusy, setBackfillBusy] = useState(false);
  const caSyncEnabled =
    (summary?.preferences?.sched_sync_corporate_actions_enabled ?? "true") === "true";
  return (
        <div className="space-y-4">
          <SettingsThemeCard />

          <Card className="p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2">
                  <Clock className="w-4 h-4 text-accent" />
                  <span>Scheduled Sync &amp; Backup Jobs (IST)</span>
                </h2>
                <p className="text-sm text-ink-muted mt-0.5">
                  Toggle automated jobs or customize their 5-field cron schedules (Asia/Kolkata).
                  Changes apply live to <span className="font-mono-code">chavanni scheduler</span>{" "}
                  (Docker or systemd) with no restart. A run missed while it was stopped is made up
                  once when it starts again.
                  {sampleMode && (
                    <span className="block mt-1 text-ink">
                      Feeds and scheduled jobs do not run with sample data; only the backup job is
                      available.
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table min-w-[760px]">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Enabled</th>
                    <th>Schedule (IST cron)</th>
                    <th>Next run (IST)</th>
                    <th>Last run</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {(summary?.scheduled_jobs || []).map((job) => {
                    const draft = cronDraft[job.job_name] ?? job.cron;
                    const dirty = draft.trim() !== job.cron;
                    const presetValue = CRON_PRESETS.some((p) => p.value === draft.trim())
                      ? draft.trim()
                      : "__custom__";
                    const isBusy = schedBusyJob === job.job_name;
                    return (
                      <tr key={job.job_name}>
                        <td>
                          <div className="font-semibold text-base">{job.label}</div>
                          <div className="text-xs text-ink-muted">
                            {job.description}
                          </div>
                        </td>
                        <td>
                          <Switch
                            checked={job.enabled}
                            disabled={isBusy}
                            aria-label={`Toggle ${job.label}`}
                            label={job.enabled ? "On" : "Paused"}
                            onCheckedChange={async (next) => {
                              setSchedBusyJob(job.job_name);
                              setErrMsg(null);
                              setStatusMsg(null);
                              try {
                                await onUpdateSchedule(job.job_name, next, job.cron);
                                setStatusMsg(
                                  `${job.label} ${next ? "enabled" : "paused"}.`
                                );
                              } catch (err) {
                                setErrMsg(
                                  err instanceof Error ? err.message : "Failed to update schedule"
                                );
                              } finally {
                                setSchedBusyJob(null);
                              }
                            }}
                          />
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Select
                              label={`Preset schedule for ${job.label}`}
                              size="sm"
                              className="!w-auto"
                              value={presetValue}
                              onValueChange={(next) => {
                                if (next !== "__custom__") {
                                  setCronDraft({ ...cronDraft, [job.job_name]: next });
                                }
                              }}
                              options={[
                                ...CRON_PRESETS.map((p) => ({ value: p.value, label: p.label })),
                                { value: "__custom__", label: "Custom cron" },
                              ]}
                            />
                            <Input
                              type="text"
                              size="sm"
                              mono
                              aria-label={`Cron expression for ${job.label}`}
                              value={draft}
                              onChange={(e) =>
                                setCronDraft({ ...cronDraft, [job.job_name]: e.target.value })
                              }
                              className="!w-32"
                            />
                            {dirty && (
                              <Button
                                size="sm"
                                disabled={isBusy}
                                onClick={async () => {
                                  setSchedBusyJob(job.job_name);
                                  setErrMsg(null);
                                  setStatusMsg(null);
                                  try {
                                    await onUpdateSchedule(job.job_name, job.enabled, draft);
                                    setStatusMsg(`Saved schedule for ${job.label}.`);
                                  } catch (err) {
                                    setErrMsg(
                                      err instanceof Error
                                        ? err.message
                                        : "Invalid cron expression"
                                    );
                                  } finally {
                                    setSchedBusyJob(null);
                                  }
                                }}
                              >
                                Save
                              </Button>
                            )}
                          </div>
                        </td>
                        <td className="font-mono-figure text-sm text-ink-muted whitespace-nowrap">
                          {job.enabled && job.next_run_at
                            ? formatIst(job.next_run_at)
                            : "Paused"}
                        </td>
                        <td>
                          {job.last_status ? (
                            <div className="space-y-0.5">
                              <Badge
                                tone={
                                  job.last_status === "ok"
                                    ? "gain"
                                    : job.last_status === "failed"
                                    ? "error"
                                    : "neutral"
                                }
                              >
                                {job.last_status}
                              </Badge>
                              {job.last_started_at && (
                                <div className="font-mono-figure text-2xs text-ink-muted">
                                  {formatIst(job.last_started_at)}
                                </div>
                              )}
                              {job.last_data_date && (
                                <div className="text-2xs text-ink-muted">
                                  Data as of {formatDayMonth(job.last_data_date)}
                                </div>
                              )}
                              {job.last_error && (
                                <div
                                  title={job.last_error}
                                  className="text-2xs text-error max-w-[180px] truncate"
                                >
                                  {job.last_error}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-sm text-ink-muted">Never</span>
                          )}
                        </td>
                        <td>
                          <div className="flex flex-col items-start gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              icon={<Play />}
                              disabled={schedBusyJob !== null || (sampleMode && job.job_name !== "backup")}
                              title={sampleMode && job.job_name !== "backup" ? "Not available with sample data" : undefined}
                              onClick={async () => {
                                setSchedBusyJob(job.job_name);
                                setErrMsg(null);
                                setStatusMsg(null);
                                try {
                                  await onRunJob(job.job_name);
                                  setStatusMsg(`Completed ${job.label}.`);
                                } catch (err) {
                                  setErrMsg(
                                    err instanceof Error ? err.message : `${job.label} failed`
                                  );
                                } finally {
                                  setSchedBusyJob(null);
                                }
                              }}
                            >
                              {isBusy ? "Working…" : "Run now"}
                            </Button>
                            {sampleMode && job.job_name !== "backup" && (
                              <span className="text-xs text-ink-muted">Not available with sample data</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="border-t border-rule pt-3 space-y-2.5">
              <div className="text-sm text-ink-muted leading-relaxed">
                <strong>Corporate-action data (NSE &amp; BSE)</strong> is enabled by default so
                splits, bonuses, and ISIN changes are detected automatically. It downloads daily
                NSE PR archives; BSE bhavcopy is fetched only when you hold a BSE-only share. You
                can pause or turn it off above at any time.
              </div>
              <form
                className="flex flex-wrap items-end gap-2.5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!backfillStart || !backfillEnd) return;
                  setBackfillBusy(true);
                  setErrMsg(null);
                  setStatusMsg(null);
                  try {
                    const res = await apiJson<{ summary?: { days_fetched?: number; rows_upserted?: number } }>(
                      "/api/jobs/sync-corporate-actions/backfill",
                      {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          start_date: backfillStart,
                          end_date: backfillEnd,
                        }),
                      }
                    );
                    const days = res.summary?.days_fetched ?? 0;
                    const rows = res.summary?.rows_upserted ?? 0;
                    setStatusMsg(
                      `Backfilled corporate-action history (${days} trading days fetched, ${rows} rows stored).`
                    );
                  } catch (err) {
                    setErrMsg(
                      err instanceof Error ? err.message : "Corporate-action backfill failed"
                    );
                  } finally {
                    setBackfillBusy(false);
                  }
                }}
              >
                <Field label="Backfill from">
                  <Input
                    size="sm"
                    type="date"
                    value={backfillStart}
                    onChange={(e) => setBackfillStart(e.target.value)}
                    disabled={sampleMode || !caSyncEnabled || backfillBusy}
                  />
                </Field>
                <Field label="Backfill to">
                  <Input
                    size="sm"
                    type="date"
                    value={backfillEnd}
                    onChange={(e) => setBackfillEnd(e.target.value)}
                    disabled={sampleMode || !caSyncEnabled || backfillBusy}
                  />
                </Field>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    sampleMode || !caSyncEnabled || backfillBusy || !backfillStart || !backfillEnd
                  }
                >
                  {backfillBusy ? "Backfilling…" : "Backfill history"}
                </Button>
              </form>
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 max-w-2xl">
                <h2 className="text-lg font-semibold">Per-holding price lookups</h2>
                <p className="text-base text-ink-muted leading-relaxed">
                  Most feeds download files that are the same for everyone (AMFI NAVs, NSE
                  bhavcopy, index lists, mutual-fund archives), so those servers learn nothing
                  about what you hold. Two history backfills ask about one holding at a time:{" "}
                  <strong>mfapi.in</strong> receives each held fund&apos;s scheme code and{" "}
                  <strong>Yahoo Finance</strong> receives each held stock, ETF or SGB ticker. Turn
                  this off and neither is asked; fund history then comes from the bulk archive
                  only, and stock history fills from daily bhavcopies from now on.
                </p>
              </div>
              <Switch
                checked={(summary?.preferences?.per_holding_lookups_enabled ?? "true") !== "false"}
                label={
                  (summary?.preferences?.per_holding_lookups_enabled ?? "true") !== "false"
                    ? "On"
                    : "Off"
                }
                aria-label="Per-holding price lookups"
                onCheckedChange={async (next) => {
                  setErrMsg(null);
                  try {
                    await onUpdatePreferences({
                      per_holding_lookups_enabled: next ? "true" : "false",
                    });
                    setStatusMsg(
                      next
                        ? "Per-holding lookups turned on."
                        : "Per-holding lookups turned off. No request will name a holding."
                    );
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to save setting");
                  }
                }}
              />
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-5 space-y-3">
              <h2 className="text-lg font-semibold">Freshness &amp; Staleness Thresholds (Days)</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErrMsg(null);
                  try {
                    const changed: Record<string, string> = {};
                    for (const [k, fallback] of Object.entries(STALENESS_DEFAULTS)) {
                      const next = prefDraft[k] ?? fallback;
                      const saved = summary?.preferences?.[k] ?? fallback;
                      if (next !== saved) changed[k] = next;
                    }
                    if (Object.keys(changed).length === 0) {
                      setStatusMsg("No threshold changes to save.");
                      return;
                    }
                    await onUpdatePreferences(changed);
                    setStatusMsg("Staleness thresholds updated.");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to save thresholds");
                  }
                }}
                className="grid grid-cols-2 gap-3 text-base"
              >
                {(
                  [
                    ["staleness_cas_days", "CAS statements (CAMS, KFintech & MFCentral, days)"],
                    [
                      "staleness_broker_days",
                      "Broker & depository statements (Zerodha & CDSL, days)",
                    ],
                    ["staleness_nav_days", "AMFI NAV feed (days)"],
                    ["staleness_bhavcopy_days", "NSE Bhavcopy (days)"],
                    ["staleness_chavanni_csv_days", "Chavanni CSV (days)"],
                    ["staleness_mf_portfolios_days", "MF portfolio disclosures (days)"],
                  ] as const
                ).map(([k, lbl]) => (
                  <Field key={k} label={lbl}>
                    <Input
                      type="number"
                      min={1}
                      value={prefDraft[k] ?? STALENESS_DEFAULTS[k]}
                      onChange={(e) => setPrefDraft({ ...prefDraft, [k]: e.target.value })}
                    />
                  </Field>
                ))}
                <div className="col-span-2 flex flex-wrap items-center gap-2">
                  <Button type="submit">Save thresholds</Button>
                  <Button
                    icon={<RotateCcw />}
                    onClick={async () => {
                      setErrMsg(null);
                      try {
                        await onResetNotes();
                        setStatusMsg("Dismissed/snoozed margin notes restored.");
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : "Failed to restore notes");
                      }
                    }}
                  >
                    Restore margin notes ({summary?.dismissed_notes_count || 0})
                  </Button>
                </div>
              </form>
            </Card>

            <DatabaseBackupCard
              summary={summary}
              sampleMode={sampleMode}
              launchMode={launchMode}
              onRunBackup={onRunBackup}
              onRestored={onRestored}
            />
          </div>

          {sampleMode ? (
            <Card className="p-4 text-base text-ink-muted">
              A second backup folder is not available with sample data.
            </Card>
          ) : (
            <SecondBackupCard
              summary={summary}
              onUpdatePreferences={onUpdatePreferences}
              onChanged={onRefresh}
            />
          )}
          <FullBackupCard
            summary={summary}
            sampleMode={sampleMode}
            launchMode={launchMode}
            onRestored={onRestored}
          />
          {!sampleMode && (
            <StatementFilesCard
              summary={summary}
              onUpdatePreferences={onUpdatePreferences}
              onChanged={onRefresh}
            />
          )}
          <DiagnosticsCard />
          <BrokerRecipesCard onMessage={(m) => { setErrMsg(null); setStatusMsg(m); }} />
          <SavedColumnMappingsCard onMessage={(m) => { setErrMsg(null); setStatusMsg(m); }} />

          <Card className="p-5 space-y-3">
            <div>
              <h2 className="text-lg font-semibold">
                Ignored Instruments (Skipped on Future Imports)
              </h2>
              <p className="text-sm text-ink-muted mt-0.5">
                Holdings removed with &ldquo;Ignore in future CAS / broker imports&rdquo; are
                automatically skipped when uploading new statements. Restore one here to import it
                again.
              </p>
            </div>
            <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Instrument</th>
                    <th>ISIN / Ticker</th>
                    <th>Kind</th>
                    <th>Ignored at</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {!summary?.ignored_instruments?.length ? (
                    <tr>
                      <td colSpan={5} className="text-center py-4 text-ink-muted">
                        No ignored instruments. Removing a holding from Holdings lets you ignore it
                        on future imports.
                      </td>
                    </tr>
                  ) : (
                    summary.ignored_instruments.map((inst) => (
                      <tr key={inst.instrument_id}>
                        <td className="font-semibold">{inst.name}</td>
                        <td className="font-mono-code text-sm">
                          {inst.isin || inst.ticker || inst.amfi_code || "—"}
                        </td>
                        <td>{inst.kind}</td>
                        <td className="font-mono-figure text-sm">
                          {inst.ignored_at ? formatIstDate(inst.ignored_at) : "—"}
                        </td>
                        <td>
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<RotateCcw />}
                            onClick={async () => {
                              setErrMsg(null);
                              setStatusMsg(null);
                              try {
                                await onRestoreIgnoredInstrument(inst.instrument_id);
                                setStatusMsg(
                                  `Restored '${inst.name}' — future statements will import it again.`
                                );
                              } catch (err) {
                                setErrMsg(
                                  err instanceof Error
                                    ? err.message
                                    : "Failed to restore instrument"
                                );
                              }
                            }}
                          >
                            Restore
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
  );
};
