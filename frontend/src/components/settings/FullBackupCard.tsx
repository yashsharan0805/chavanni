import { Download, Lock, ShieldCheck, Upload } from "lucide-react";
import React, { useRef, useState } from "react";
import type { components } from "../../api/schema";
import { dataModeHeaders } from "../../lib/api";
import { RestoreConfirmDialog } from "./RestoreConfirmDialog";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type RestoreResponse = components["schemas"]["RestoreResponse"];

export interface FullBackupCardProps {
  summary: SettingsSummaryResponse | null;
  sampleMode?: boolean;
  launchMode?: "start" | "web";
  onRestored?: (res: RestoreResponse) => Promise<void> | void;
}

const MIN_PASSPHRASE = 12;

export const FullBackupCard: React.FC<FullBackupCardProps> = ({
  summary,
  sampleMode = false,
  launchMode = "web",
  onRestored,
}) => {
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [restoreFormError, setRestoreFormError] = useState<string | null>(null);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreDialogError, setRestoreDialogError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showCliCommands = launchMode !== "start";

  const download = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    if (passphrase.length < MIN_PASSPHRASE) {
      setError(`The passphrase must be at least ${MIN_PASSPHRASE} characters long.`);
      return;
    }
    if (passphrase !== confirm) {
      setError("The passphrases did not match.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/backup/full", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...dataModeHeaders() },
        body: JSON.stringify({ passphrase }),
      });
      if (!res.ok) {
        let detail = `Backup failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.detail) detail = String(body.detail);
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const blob = await res.blob();
      const filename =
        res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ||
        "chavanni-full.chavanni-backup";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setPassphrase("");
      setConfirm("");
      setMessage("Encrypted full backup downloaded. Keep its passphrase somewhere safe.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Backup failed");
    } finally {
      setBusy(false);
    }
  };

  const startRestoreUpload = (event: React.FormEvent) => {
    event.preventDefault();
    setRestoreFormError(null);
    setRestoreDialogError(null);
    if (sampleMode) {
      setRestoreFormError("Leave sample mode before restoring an encrypted full backup.");
      return;
    }
    if (!restoreFile) {
      setRestoreFormError("Choose an encrypted .chavanni-backup file first.");
      return;
    }
    if (!restorePassphrase) {
      setRestoreFormError("Enter the passphrase for this encrypted backup.");
      return;
    }
    setRestoreDialogOpen(true);
  };

  const confirmRestoreUpload = async () => {
    if (!restoreFile) return;
    setRestoreBusy(true);
    setRestoreDialogError(null);
    const fd = new FormData();
    fd.append("file", restoreFile);
    fd.append("passphrase", restorePassphrase);
    fd.append("confirm", "true");
    try {
      const res = await fetch("/api/backup/restore/upload", {
        method: "POST",
        headers: { ...dataModeHeaders() },
        body: fd,
      });
      if (!res.ok) {
        let detail = `Restore failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.detail) detail = String(body.detail);
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const data = (await res.json()) as RestoreResponse;
      setRestoreDialogOpen(false);
      setRestoreFile(null);
      setRestorePassphrase("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setMessage(data.message);
      await onRestored?.(data);
    } catch (err) {
      setRestoreDialogError(err instanceof Error ? err.message : "Restore failed");
    } finally {
      setRestoreBusy(false);
    }
  };

  return (
    <div className="cv-card p-5 space-y-3 text-[13px]">
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold flex items-center gap-1.5">
          <Lock className="w-4 h-4 text-[var(--cv-accent)]" />
          <span>Complete encrypted backup</span>
        </h2>
        <p className="text-[12px] text-[var(--cv-ink-muted)] leading-relaxed">
          One passphrase-protected file with a consistent copy of the database made while the app
          keeps running, the master key, <span className="font-mono-code">config.toml</span>{" "}
          and the raw statements in{" "}
          <span className="font-mono-code break-all">
            {summary?.imports_path || "imports/"}
          </span>
          . The passphrase is only used for this download, never stored or logged, and must be at
          least {MIN_PASSPHRASE} characters. Keep the file and passphrase apart.
        </p>
      </div>
      <form onSubmit={download} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block">
          <span className="text-[12px] text-[var(--cv-ink-muted)]">Passphrase</span>
          <input
            type="password"
            value={passphrase}
            autoComplete="new-password"
            onChange={(e) => setPassphrase(e.target.value)}
            className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)]"
          />
        </label>
        <label className="block">
          <span className="text-[12px] text-[var(--cv-ink-muted)]">Confirm passphrase</span>
          <input
            type="password"
            value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)}
            className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)]"
          />
        </label>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12.5px] font-semibold disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{busy ? "Encrypting…" : "Download encrypted full backup"}</span>
          </button>
          {showCliCommands && (
            <span className="text-[11.5px] text-[var(--cv-ink-muted)]">
              Same on the command line:{" "}
              <span className="font-mono-code">uv run chavanni backup-encrypted &lt;file&gt;</span>
            </span>
          )}
        </div>
      </form>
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

      <div className="border-t border-[var(--cv-rule)] pt-3 space-y-2.5">
        <div className="space-y-0.5">
          <h3 className="text-[13.5px] font-semibold text-[var(--cv-ink)]">
            Restore from encrypted full backup
          </h3>
          <p className="text-[12px] text-[var(--cv-ink-muted)] leading-relaxed">
            Upload a <span className="font-mono-code">.chavanni-backup</span> file and enter its
            passphrase to restore the database, master key, configuration, and raw statements in
            one step.
          </p>
        </div>
        <form onSubmit={startRestoreUpload} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-[12px] text-[var(--cv-ink-muted)]">Encrypted backup file</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".chavanni-backup,application/octet-stream"
              disabled={sampleMode || restoreBusy}
              onChange={(e) => {
                setRestoreFormError(null);
                setRestoreFile(e.target.files?.[0] ?? null);
              }}
              className="mt-1 block w-full text-[12px] file:mr-2 file:px-2.5 file:py-1 file:rounded-[2px] file:border file:border-[var(--cv-rule-strong)] file:bg-[var(--cv-surface)] file:text-[12px] file:font-semibold disabled:opacity-50"
            />
          </label>
          <label className="block">
            <span className="text-[12px] text-[var(--cv-ink-muted)]">Backup passphrase</span>
            <input
              type="password"
              value={restorePassphrase}
              autoComplete="current-password"
              disabled={sampleMode || restoreBusy}
              onChange={(e) => {
                setRestoreFormError(null);
                setRestorePassphrase(e.target.value);
              }}
              className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] disabled:opacity-50"
            />
          </label>
          <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={sampleMode || restoreBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12.5px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restore from encrypted backup</span>
            </button>
            {sampleMode && (
              <span className="text-[11.5px] text-[var(--cv-ink-muted)]">
                Not available in sample mode. Leave sample mode to restore real data.
              </span>
            )}
          </div>
        </form>
        {restoreFormError && (
          <div
            role="alert"
            className="rounded-[2px] border border-[var(--cv-error)]/50 bg-[var(--cv-error-soft)] px-2.5 py-1.5 text-[12px] text-[var(--cv-error)] break-words"
          >
            {restoreFormError}
          </div>
        )}
      </div>

      {showCliCommands && (
        <div className="rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-sunken)] p-2.5 space-y-1 text-[11.5px] text-[var(--cv-ink-muted)] leading-relaxed">
          <div className="flex items-start gap-1.5 text-[var(--cv-ink)] font-semibold">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>Restoring on a new machine</span>
          </div>
          <p>
            Install Chavanni, then run{" "}
            <span className="font-mono-code text-[var(--cv-ink)]">
              uv run chavanni restore &lt;file&gt;
            </span>{" "}
            and enter the passphrase. In Docker:{" "}
            <span className="font-mono-code text-[var(--cv-ink)]">
              docker compose run --rm -it web chavanni restore /data/&lt;file&gt;
            </span>
            . It asks for nothing else from the old machine; saved CAS passwords work again because
            the master key is restored. If data already exists there it refuses unless you add{" "}
            <span className="font-mono-code">--yes</span>, and then saves the old database, key,
            config and statements as one pre-restore entry first.
          </p>
          <p>
            Passkeys depend on the address the app runs at (its domain name or localhost). On the
            same address they work as before. If the address changed, use the recovery key under
            Security &amp; Secrets, or from a shell on the host run{" "}
            <span className="font-mono-code text-[var(--cv-ink)]">
              uv run chavanni auth create-session
            </span>{" "}
            and register a new passkey; old passkeys for the old address stay unusable.
          </p>
        </div>
      )}

      <RestoreConfirmDialog
        open={restoreDialogOpen}
        title="Restore encrypted full backup?"
        sourceName={restoreFile?.name ?? ""}
        mode="encrypted-full"
        busy={restoreBusy}
        error={restoreDialogError}
        onConfirm={confirmRestoreUpload}
        onClose={() => {
          setRestoreDialogOpen(false);
          setRestoreDialogError(null);
          setRestorePassphrase("");
        }}
      />
    </div>
  );
};
