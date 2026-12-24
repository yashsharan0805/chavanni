import { AlertTriangle, RefreshCw } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { formatDayMonth, formatIst } from "../../lib/istDate";
import { Badge, Callout, Card } from "../ui";

type DataHealthBackupDto = components["schemas"]["DataHealthBackupDto"];

export interface BackupHealthSectionProps {
  backup: DataHealthBackupDto;
  privacy: boolean;
  backupLink: string;
  onNavigate: (path: string) => void;
  maskText: (text: string | null | undefined, privacy: boolean) => string;
  runStatusLabel: (status: string | null | undefined) => string;
  LinkButton: React.FC<{ path: string; label: string; onNavigate: (path: string) => void }>;
}

export const BackupHealthSection: React.FC<BackupHealthSectionProps> = ({
  backup,
  privacy,
  backupLink,
  onNavigate,
  maskText,
  runStatusLabel,
  LinkButton,
}) => {
  const damaged = backup.damaged_files ?? [];
  const second = backup.second;
  return (
    <Card as="section" className="p-4 sm:p-5 space-y-3">
      <h2 className="text-lg font-semibold text-ink">Last good backup</h2>
      <Callout tone="info">
        Daily, monthly and unencrypted second-folder copies are database copies only: they leave out
        the master key (saved CAS passwords), <span className="font-mono-code">config.toml</span> and
        the raw statements. Encrypted second-folder copies and an encrypted full backup include them.
      </Callout>
      {backup.last_good_date ? (
        <div
          className={`rounded-box border p-3.5 space-y-1 ${
            backup.stale
              ? "border-warning/60 bg-warning-soft/60"
              : "border-rule bg-surface-sunken"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-lg font-semibold text-ink">
              {formatDayMonth(backup.last_good_date)}
            </div>
            {backup.stale && (
              <Badge tone="warning">
                <AlertTriangle />
                <span>Old</span>
              </Badge>
            )}
          </div>
          {backup.stale && backup.limit_days !== null && backup.age_days !== null && (
            <div className="text-sm text-warning">
              {backup.age_days} days old; the limit is {backup.limit_days} days.
            </div>
          )}
          <div className="text-sm text-ink-muted break-words">
            {backup.kind ? `${backup.kind} · ` : ""}
            {backup.file}
          </div>
        </div>
      ) : (
        <Callout
          tone="warning"
          action={<LinkButton path={backupLink} label="Open backup settings" onNavigate={onNavigate} />}
        >
          No backup yet.
        </Callout>
      )}
      {damaged.length > 0 && (
        <div className="rounded-box border border-error/50 bg-error-soft px-3 py-2 text-sm text-error leading-relaxed break-words">
          <span className="font-semibold">Damaged backup files skipped: </span>
          {damaged.map((f) => f.name).join(", ")}
        </div>
      )}
      {second && second.status !== "not_configured" && second.configured_path && (
        <div
          className={`rounded-box border p-3.5 space-y-1 ${
            second.status === "failed" || second.status === "unavailable"
              ? "border-warning/60 bg-warning-soft/60"
              : "border-rule bg-surface-sunken"
          }`}
        >
          <div className="text-sm font-semibold text-ink break-all">
            Second folder: {second.configured_path}
          </div>
          {second.last_good_date ? (
            <div className="text-sm text-ink-muted break-words">
              Last good copy there: {formatDayMonth(second.last_good_date)}
              {second.kind ? ` · ${second.kind}` : ""}
              {second.file ? ` · ${second.file}` : ""}
              {second.age_days !== null && second.age_days !== undefined
                ? ` · ${second.age_days} day${second.age_days === 1 ? "" : "s"} old`
                : ""}
              {second.stale ? " (old)" : ""}
            </div>
          ) : (
            <div className="text-sm text-ink-muted">
              No good copy in the second folder yet.
            </div>
          )}
          {second.same_device && (
            <div className="text-sm text-warning leading-relaxed">
              Same disk as the data folder. One disk failure loses both copies.
            </div>
          )}
          {second.error && (
            <div className="text-sm text-warning break-words leading-relaxed">
              {maskText(second.error, privacy)}
            </div>
          )}
          {(second.status === "failed" || second.status === "unavailable") && (
            <LinkButton path={backupLink} label="Fix in Settings" onNavigate={onNavigate} />
          )}
        </div>
      )}
      {(backup.last_run_status || backup.last_run_at) && (
        <div className="text-sm text-ink space-y-1">
          <div>
            <span className="text-ink-muted">Last backup run: </span>
            <span
              className={
                backup.last_run_status === "failed" ? "font-semibold text-error" : ""
              }
            >
              {runStatusLabel(backup.last_run_status)}
            </span>
            {backup.last_run_at && (
              <span className="text-ink-muted"> · {formatIst(backup.last_run_at)}</span>
            )}
          </div>
          {backup.last_error && (
            <div className="rounded-box border border-error/50 bg-error-soft px-2.5 py-1.5 text-sm text-error break-words leading-relaxed">
              {maskText(backup.last_error, privacy)}
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-1.5 text-sm text-ink-muted">
        <RefreshCw className="w-3 h-3" />
        <span>Backups are checked with the same restore check before they are shown.</span>
      </div>
    </Card>
  );
};
