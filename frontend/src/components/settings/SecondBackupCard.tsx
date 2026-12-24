import { AlertTriangle, CheckCircle2, HardDrive } from "../ui/icons";
import React, { useEffect, useState } from "react";
import type { components } from "../../api/schema";
import { ApiError } from "../../lib/api";
import { formatDayMonth, formatIst } from "../../lib/istDate";
import { SecondBackupEncryption } from "./SecondBackupEncryption";
import { Badge, Button, Callout, Card, Input } from "../ui";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type PreferencesUpdateResponse = components["schemas"]["PreferencesUpdateResponse"];

export interface SecondBackupCardProps {
  summary: SettingsSummaryResponse | null;
  onUpdatePreferences: (
    prefs: Record<string, string>,
    confirmBackupSecondDir?: boolean
  ) => Promise<PreferencesUpdateResponse>;
  onChanged: () => Promise<void>;
}

export const SecondBackupCard: React.FC<SecondBackupCardProps> = ({
  summary,
  onUpdatePreferences,
  onChanged,
}) => {
  const saved = summary?.preferences?.backup_second_dir ?? "";
  const status = summary?.second_backup ?? null;
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [needsConfirm, setNeedsConfirm] = useState(false);

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const save = async (value: string, confirm = false) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setWarning(null);
    setNeedsConfirm(false);
    try {
      const res = await onUpdatePreferences(
        { backup_second_dir: value.trim() },
        confirm
      );
      setMessage(
        value.trim()
          ? "Second backup folder saved."
          : "Second backup folder cleared."
      );
      if (res.warning) setWarning(res.warning);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNeedsConfirm(true);
      }
      setError(err instanceof Error ? err.message : "Failed to save the second backup folder");
    } finally {
      setBusy(false);
    }
  };

  const hasProblem = status?.status === "failed" || status?.status === "unavailable";
  return (
    <Card className="p-5 space-y-3 text-base">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold flex items-center gap-1.5">
          <HardDrive className="w-4 h-4 text-accent" />
          <span>Second backup folder</span>
        </h2>
        <p className="text-sm text-ink-muted leading-relaxed">
          Optional extra copy, for example on a mounted drive. Set an existing folder and confirm:
          Chavanni writes a small marker with this installation&apos;s id once, so a drive that is
          not mounted is never silently replaced by a folder on the same disk. A missing marker is
          always a failure; to mark a new drive, save this setting again and confirm. The local
          backup still succeeds if this folder is unavailable, full or read-only, and Quality
          shows the warning and the last good copy here.
        </p>
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <label className="flex-1 min-w-0">
          <span className="sr-only">Second backup folder path</span>
          <Input
            type="text"
            mono
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setNeedsConfirm(false);
            }}
            placeholder="/media/you/backup-drive/chavanni"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || draft.trim() === saved} onClick={() => save(draft, false)}>
            Save folder
          </Button>
          {needsConfirm && draft.trim() && (
            <Button disabled={busy} onClick={() => save(draft, true)}>
              Use this folder for this installation
            </Button>
          )}
          {saved && (
            <Button variant="ghost" disabled={busy} onClick={() => save("")}>
              Clear
            </Button>
          )}
        </div>
      </div>
      {message && <Callout tone="success">{message}</Callout>}
      {error && (
        <Callout tone="error" className="break-words">
          {error}
        </Callout>
      )}
      {warning && (
        <Callout tone="warning" className="break-words">
          {warning}
        </Callout>
      )}
      {status && status.status !== "not_configured" && (
        <div
          className={`rounded-box border p-3 space-y-1.5 ${
            hasProblem
              ? "border-warning/60 bg-warning-soft/60"
              : "border-rule bg-surface-sunken"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold break-all">
              {status.configured_path}
            </span>
            {hasProblem ? (
              <Badge tone="warning">
                <AlertTriangle />
                <span>{status.status === "unavailable" ? "Unavailable" : "Backup failed"}</span>
              </Badge>
            ) : status.status === "ok" ? (
              <Badge tone="gain">
                <CheckCircle2 />
                <span>Healthy</span>
              </Badge>
            ) : (
              <Badge tone="warning">
                {status.status === "old"
                  ? "Last copy is old"
                  : status.status === "failed"
                  ? "Backup failed"
                  : "No copy yet"}
              </Badge>
            )}
          </div>
          {status.last_good_date ? (
            <div className="text-sm text-ink">
              Last good copy there:{" "}
              <span className="font-semibold">{formatDayMonth(status.last_good_date)}</span>
              {status.kind ? ` · ${status.kind}` : ""}
              {status.file ? ` · ${status.file}` : ""}
              {status.latest_encrypted && status.size_bytes
                ? ` · encrypted, ${(status.size_bytes / (1024 * 1024)).toFixed(1)} MB`
                : ""}
              {status.age_days !== null && status.age_days !== undefined
                ? ` · ${status.age_days} day${status.age_days === 1 ? "" : "s"} old`
                : ""}
            </div>
          ) : (
            <div className="text-sm text-ink-muted">
              No good copy in the second folder yet.
            </div>
          )}
          {status.last_attempt_at && (
            <div className="text-sm text-ink-muted">
              Last backup attempt: {formatIst(status.last_attempt_at)}
              {status.last_attempt_status ? ` · ${status.last_attempt_status}` : ""}
            </div>
          )}
          {status.same_device && (
            <div className="rounded-box border border-warning/50 bg-surface px-2.5 py-1.5 text-sm text-warning leading-relaxed">
              Same disk as the data folder. One disk failure loses both copies. A separate mounted drive is safer.
            </div>
          )}
          {status.error && (
            <div className="rounded-box border border-warning/50 bg-surface px-2.5 py-1.5 text-sm text-warning break-words leading-relaxed">
              {status.error}
            </div>
          )}
        </div>
      )}
      {status && (status.status !== "not_configured" || status.encrypted) && (
        <SecondBackupEncryption status={status} onChanged={onChanged} />
      )}
    </Card>
  );
};
