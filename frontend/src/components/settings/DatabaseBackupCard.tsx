import { Check, Copy, RefreshCw, RotateCcw } from "../ui/icons";
import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { formatIst } from "../../lib/istDate";
import { Button, Callout, Card } from "../ui";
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
  const [copiedState, setCopiedState] = useState<{
    kind: "command" | "path";
    value: string;
  } | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupFileDto | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const backups: BackupFileDto[] = summary?.backups ?? [];
  const kindsPresent = new Set(backups.map((b) => b.kind));
  const showCliCommands = launchMode !== "start";

  const copyValue = async (kind: "command" | "path", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setError(null);
      setCopiedState({ kind, value });
      setTimeout(
        () =>
          setCopiedState((cur) =>
            cur && cur.kind === kind && cur.value === value ? null : cur
          ),
        1500
      );
    } catch {
      setCopiedState(null);
      setError(`Could not copy to clipboard. Copy manually: ${value}`);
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
    <Card className="p-5 space-y-3 text-base">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Database &amp; Backups</h2>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          icon={<RefreshCw className={busy ? "animate-spin" : undefined} />}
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
        >
          Run backup now
        </Button>
      </div>
      <div className="space-y-1 text-sm text-ink-muted">
        <div>
          Database file:{" "}
          <span className="font-mono-code text-ink break-all">{summary?.db_path}</span>
        </div>
        <div>
          Database version {summary?.schema_version} · Size:{" "}
          {summary ? `${(summary.db_size_bytes / 1024).toFixed(1)} KB` : "—"}
        </div>
      </div>
      {message && <Callout tone="success">{message}</Callout>}
      {error && (
        <Callout tone="error" className="break-words">
          {error}
        </Callout>
      )}
      <div className="border border-rule rounded-box overflow-x-auto max-h-[260px]" tabIndex={0}>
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
                <td colSpan={4} className="text-center py-4 text-ink-muted">
                  No backups created yet. Click &ldquo;Run backup now&rdquo; above.
                </td>
              </tr>
            ) : (
              backups.map((b) => (
                <tr key={`${b.kind}-${b.path ?? b.name}`}>
                  <td className="font-mono-code text-sm break-all">
                    <div>
                      <span>{b.name}</span>
                      {b.verified === false && (
                        <span className="ml-1.5 text-xs font-sans font-semibold text-warning">
                          unverified
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-sans text-ink-muted">
                      <span className="whitespace-nowrap">{formatIst(b.modified_at)}</span>
                      {showCliCommands && b.restore_command && (
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => copyValue("command", b.restore_command!)}
                          title={b.restore_command}
                          icon={copiedState?.kind === "command" && copiedState.value === b.restore_command ? <Check /> : <Copy />}
                        >
                          {copiedState?.kind === "command" && copiedState.value === b.restore_command ? "Copied" : "Copy restore command"}
                        </Button>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap">{KIND_LABELS[b.kind] ?? b.kind}</td>
                  <td className="num whitespace-nowrap">{(b.size_bytes / 1024).toFixed(1)} KB</td>
                  <td className="whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {b.path && (
                        <Button
                          size="sm"
                          title={b.path}
                          aria-label={`Copy path for ${b.name}`}
                          onClick={() => copyValue("path", b.path!)}
                          icon={copiedState?.kind === "path" && copiedState.value === b.path ? <Check /> : <Copy />}
                        >
                          {copiedState?.kind === "path" && copiedState.value === b.path ? "Copied" : "Copy path"}
                        </Button>
                      )}
                    {b.verified !== false ? (
                      <Button
                        size="sm"
                        icon={<RotateCcw />}
                        disabled={sampleMode || restoreBusy}
                        title={sampleMode ? "Not available in sample mode" : `Restore ${b.name}`}
                        aria-label={`Restore ${b.name}`}
                        onClick={() => {
                          setRestoreError(null);
                          setRestoreTarget(b);
                        }}
                      >
                        Restore
                      </Button>
                    ) : !b.path ? (
                      <span className="text-xs text-ink-muted">—</span>
                    ) : null}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {sampleMode && backups.length > 0 && (
        <p className="text-sm text-ink-muted">
          In-app restore is disabled in sample mode. Leave sample mode to restore a real backup.
        </p>
      )}
      <div className="space-y-1 text-sm text-ink-muted leading-relaxed">
        {showCliCommands ? (
          <p>
            Click <strong className="text-ink">Restore</strong> on any verified copy
            above, or restore from a shell after stopping the app:{" "}
            <span className="font-mono-code text-ink">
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
            Click <strong className="text-ink">Restore</strong> on any verified copy
            above to roll back. Before replacing anything, Chavanni saves your current data under{" "}
            <span className="font-mono-code">backups/pre-restore/</span> so you can undo the
            restore if needed.
          </p>
        )}
        <p className="rounded-box border border-rule bg-surface-sunken px-2.5 py-2">
          <span className="font-semibold text-ink">What each copy leaves out: </span>
          daily, monthly and unencrypted second-folder copies are database copies only. They do not include
          the master key (so saved CAS passwords do not work from them),{" "}
          <span className="font-mono-code">config.toml</span> or the raw statements under{" "}
          <span className="font-mono-code break-all">{summary?.imports_path || "imports/"}</span>
          . Encrypted second-folder copies and the complete encrypted backup below include those.
        </p>
        {[...kindsPresent]
          .filter((k) => (showCliCommands ? KIND_NOTES_WEB[k] : KIND_NOTES_START[k]))
          .map((k) => (
            <p key={k}>
              <span className="font-semibold text-ink">{KIND_LABELS[k]}: </span>
              {showCliCommands ? KIND_NOTES_WEB[k] : KIND_NOTES_START[k]}
            </p>
          ))}
        <p>
          Local backups keep 14 daily and 12 monthly copies. Pre-migration and pre-restore copies are
          never pruned automatically, and pre-restore folders are listed as one entry that restores
          the database, master key, config and statements together.
        </p>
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
        mayHaveScheduler={showCliCommands}
        onConfirm={handleConfirmRestore}
        onClose={() => {
          setRestoreTarget(null);
          setRestoreError(null);
        }}
      />
    </Card>
  );
};
