import { Check, Copy, RefreshCw, RotateCcw } from "lucide-react";
import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { formatIst } from "../../lib/istDate";
import { RestoreConfirmDialog } from "./RestoreConfirmDialog";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type BackupFileDto = components["schemas"]["BackupFileDto"];
type RestoreResponse = components["schemas"]["RestoreResponse"];

export interface DatabaseBackupCardProps {
  summary: SettingsSummaryResponse | null;
  sampleMode?: boolean;
  launchMode?: "start" | "web";
  onRunBackup: () => Promise<void>;
  onRestored?: (res: RestoreResponse) => Promise<void> | void;
}

const KIND_LABELS: Record<string, string> = {
  daily: "Daily",
  monthly: "Monthly",
  "pre-migration": "Before migration",
  "pre-upgrade": "Before upgrade",
  "pre-restore": "Before restore",
};

const KIND_NOTES_WEB: Record<string, string> = {
  "pre-migration":
    "Written by uv run chavanni migrate or a service starting on an older schema. Restore it with the command shown, then run uv run chavanni migrate again if it is older than the current version.",
  "pre-upgrade":
    "Automatic copy made before starting a newer version of Chavanni.",
  "pre-restore":
    "The database, master key, config and statements as they were before a restore (or the unverified files of a damaged one). Restore this one entry with the command shown to undo that restore, including saved CAS passwords.",
};

const KIND_NOTES_START: Record<string, string> = {
  "pre-migration":
    "Automatic backup written before upgrading the database schema. Click Restore on the entry above to roll back to it.",
  "pre-upgrade":
    "Automatic copy made before starting a newer version of Chavanni.",
  "pre-restore":
    "The database, master key, config and statements as they were before a restore (or the unverified files of a damaged one). Click Restore on this entry above to undo that restore, including saved CAS passwords.",
};

export const DatabaseBackupCard: React.FC<DatabaseBackupCardProps> = ({
  summary,
  sampleMode = false,
  launchMode = "web",
  onRunBackup,
  onRestored,
}) => {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupFileDto | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const backups: BackupFileDto[] = summary?.backups ?? [];
  const kindsPresent = new Set(backups.map((b) => b.kind));
  const showCliCommands = launchMode !== "start";

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedPath(command);
      setTimeout(() => setCopiedPath((cur) => (cur === command ? null : cur)), 1500);
    } catch {
      setCopiedPath(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoreBusy(true);
    setRestoreError(null);
    try {
      const res = await apiJson<RestoreResponse>("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: restoreTarget.kind,
          name: restoreTarget.name,
          confirm: true,
        }),
      });
      setRestoreTarget(null);
      setMessage(res.message);
      await onRestored?.(res);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "Restore failed");
    } finally {
      setRestoreBusy(false);
    }
  };

  return (
    <div className="cv-card p-5 space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">Database &amp; Backups</h2>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            setMessage(null);
            try {
              await onRunBackup();
              setMessage("Backup completed and passed its consistency check.");
            } catch (err) {
              setError(err instanceof Error ? err.message : "Backup failed");
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
          <span>Run backup now</span>
        </button>
      </div>
      <div className="space-y-1 text-[12px] text-[var(--cv-ink-muted)]">
        <div>
          Database file:{" "}
          <span className="font-mono-code text-[var(--cv-ink)] break-all">{summary?.db_path}</span>
        </div>
        <div>
          Database version {summary?.schema_version} · Size:{" "}
          {summary ? `${(summary.db_size_bytes / 1024).toFixed(1)} KB` : "—"}
        </div>
      </div>
      {message && (
        <div className="rounded-[2px] border border-[var(--cv-gain)]/45 bg-[var(--cv-gain-soft)] px-2.5 py-1.5 text-[12px] text-[var(--cv-gain)]">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-[2px] border border-[var(--cv-error)]/50 bg-[var(--cv-error-soft)] px-2.5 py-1.5 text-[12px] text-[var(--cv-error)] break-words">
          {error}
        </div>
      )}
      <div className="border border-[var(--cv-rule)] rounded-[2px] overflow-x-auto max-h-[260px]" tabIndex={0}>
        <table className="cv-ledger-table min-w-[360px]">
          <thead>
            <tr>
              <th>Backup file</th>
              <th>Tier</th>
              <th className="num">Size</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {backups.length === 0 ? (
              <tr>
                <td colSpan={4} className="text-center py-4 text-[var(--cv-ink-muted)]">
                  No backups created yet. Click &ldquo;Run backup now&rdquo; above.
                </td>
              </tr>
            ) : (
              backups.map((b) => (
                <tr key={`${b.kind}-${b.path ?? b.name}`}>
                  <td className="font-mono-code text-[11.5px] break-all">
                    <div>
                      <span>{b.name}</span>
                      {b.verified === false && (
                        <span className="ml-1.5 text-[10.5px] font-sans font-semibold text-[var(--cv-warning)]">
                          unverified
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-sans text-[var(--cv-ink-muted)]">
                      <span className="whitespace-nowrap">{formatIst(b.modified_at)}</span>
                      {showCliCommands && b.restore_command && (
                        <button
                          type="button"
                          onClick={() => copyCommand(b.restore_command!)}
                          className="inline-flex items-center gap-0.5 whitespace-nowrap text-[var(--cv-accent)] hover:underline"
                          title={b.restore_command}
                        >
                          {copiedPath === b.restore_command ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedPath === b.restore_command ? "Copied" : "Copy restore command"}</span>
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap">{KIND_LABELS[b.kind] ?? b.kind}</td>
                  <td className="num whitespace-nowrap">{(b.size_bytes / 1024).toFixed(1)} KB</td>
                  <td className="whitespace-nowrap">
                    {b.verified !== false ? (
                      <button
                        type="button"
                        disabled={sampleMode || restoreBusy}
                        title={sampleMode ? "Not available in sample mode" : `Restore ${b.name}`}
                        aria-label={`Restore ${b.name}`}
                        onClick={() => {
                          setRestoreError(null);
                          setRestoreTarget(b);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[11.5px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Restore</span>
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--cv-ink-muted)]">—</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {sampleMode && backups.length > 0 && (
        <p className="text-[11.5px] text-[var(--cv-ink-muted)]">
          In-app restore is disabled in sample mode. Leave sample mode to restore a real backup.
        </p>
      )}
      <div className="space-y-1 text-[11.5px] text-[var(--cv-ink-muted)] leading-relaxed">
        {showCliCommands ? (
          <p>
            Click <strong className="text-[var(--cv-ink)]">Restore</strong> on any verified copy
            above, or restore from a shell after stopping the app:{" "}
            <span className="font-mono-code text-[var(--cv-ink)]">
              uv run chavanni restore &lt;file&gt;
            </span>
            . In Docker use{" "}
            <span className="font-mono-code">
              docker compose run --rm web chavanni restore &lt;file&gt;
            </span>
            . Restore saves the current database (and, for a full restore, the old key, config and
            statements) as one pre-restore entry under{" "}
            <span className="font-mono-code">backups/pre-restore/</span> first and refuses while
            another process or job is running.
          </p>
        ) : (
          <p>
            Click <strong className="text-[var(--cv-ink)]">Restore</strong> on any verified copy
            above to roll back. Before replacing anything, Chavanni saves your current data under{" "}
            <span className="font-mono-code">backups/pre-restore/</span> so you can undo the
            restore if needed.
          </p>
        )}
        <p className="rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)] px-2.5 py-2">
          <span className="font-semibold text-[var(--cv-ink)]">What each copy leaves out: </span>
          daily, monthly and second-folder copies are database copies only. They do not include
          the master key (so saved CAS passwords do not work from them),{" "}
          <span className="font-mono-code">config.toml</span> or the raw statements under{" "}
          <span className="font-mono-code break-all">{summary?.imports_path || "imports/"}</span>
          . Use the complete encrypted backup below to include those.
        </p>
        {[...kindsPresent]
          .filter((k) => (showCliCommands ? KIND_NOTES_WEB[k] : KIND_NOTES_START[k]))
          .map((k) => (
            <p key={k}>
              <span className="font-semibold text-[var(--cv-ink)]">{KIND_LABELS[k]}: </span>
              {showCliCommands ? KIND_NOTES_WEB[k] : KIND_NOTES_START[k]}
            </p>
          ))}
        <p>
          Local backups keep 14 daily and 12 monthly copies. Pre-migration and pre-restore copies are
          never pruned automatically, and pre-restore folders are listed as one entry that restores
          the database, master key, config and statements together.
        </p>
        <div className="rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)] p-2.5 space-y-1">
          <div className="font-semibold text-[var(--cv-ink)]">Raw statements</div>
          <p>
            Stored unencrypted (owner-only permissions) under{" "}
            <span className="font-mono-code text-[var(--cv-ink)] break-all">
              {summary?.imports_path || "imports/"}
            </span>
            : {summary?.raw_statements_count ?? 0} file
            {summary?.raw_statements_count === 1 ? "" : "s"},{" "}
            {summary?.raw_statements_size_bytes
              ? `${(summary.raw_statements_size_bytes / 1024).toFixed(1)} KB`
              : "0 KB"}
            . They are kept until you delete them and are never expired or removed automatically;
            the encrypted full backup below includes them.
          </p>
        </div>
        <div className="flex items-start gap-1.5">
          <RotateCcw className="w-3 h-3 shrink-0 mt-0.5" />
          <span>
            An import made from a ledger export does not need its original statement file; undo
            history is kept inside the export archive.
          </span>
        </div>
      </div>
      <RestoreConfirmDialog
        open={restoreTarget !== null}
        title={restoreTarget?.is_bundle ? "Restore pre-restore bundle?" : "Restore database backup?"}
        sourceName={restoreTarget?.name ?? ""}
        mode={restoreTarget?.is_bundle ? "bundle" : "db-only"}
        busy={restoreBusy}
        error={restoreError}
        onConfirm={handleConfirmRestore}
        onClose={() => {
          setRestoreTarget(null);
          setRestoreError(null);
        }}
      />
    </div>
  );
};
