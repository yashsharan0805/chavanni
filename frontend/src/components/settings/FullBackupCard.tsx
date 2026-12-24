import { Download, Lock, ShieldCheck, Upload } from "../ui/icons";
import React, { useRef, useState } from "react";
import type { components } from "../../api/schema";
import { dataModeHeaders } from "../../lib/api";
import { Button, Callout, Card, Field, Input } from "../ui";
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
        let detail =
          res.status === 413
            ? "The web server in front of Chavanni, such as Caddy or nginx, refused this file because of its size. Nothing was changed. Raise its upload limit to 513 MiB for /api/backup/restore/upload, as in Chavanni's deploy/Caddyfile, or restore with the command line."
            : `Restore failed (${res.status})`;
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
    <Card className="p-5 space-y-3 text-base">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold flex items-center gap-1.5">
          <Lock className="w-4 h-4 text-accent" />
          <span>Complete encrypted backup</span>
        </h2>
        <p className="text-sm text-ink-muted leading-relaxed">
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
        <Field label="Passphrase">
          <Input
            type="password"
            value={passphrase}
            autoComplete="new-password"
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </Field>
        <Field label="Confirm passphrase">
          <Input
            type="password"
            value={confirm}
            autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" disabled={busy} icon={<Download />}>
            {busy ? "Encrypting…" : "Download encrypted full backup"}
          </Button>
          {showCliCommands && (
            <span className="text-sm text-ink-muted">
              Same on the command line:{" "}
              <span className="font-mono-code">uv run chavanni backup-encrypted &lt;file&gt;</span>
            </span>
          )}
        </div>
      </form>
      {message && <Callout tone="success">{message}</Callout>}
      {error && (
        <Callout tone="error" className="break-words">
          {error}
        </Callout>
      )}
      <div className="border-t border-rule pt-3 space-y-2.5">
        <div className="space-y-0.5">
          <h3 className="text-md font-semibold text-ink">
            Restore from encrypted full backup
          </h3>
          <p className="text-sm text-ink-muted leading-relaxed">
            Upload a <span className="font-mono-code">.chavanni-backup</span> file and enter its
            passphrase to restore the database, master key, configuration, and raw statements in
            one step.
          </p>
        </div>
        <form onSubmit={startRestoreUpload} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-sm text-ink-muted">Encrypted backup file</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".chavanni-backup,application/octet-stream"
              disabled={sampleMode || restoreBusy}
              onChange={(e) => {
                setRestoreFormError(null);
                setRestoreFile(e.target.files?.[0] ?? null);
              }}
              className="mt-1 block w-full text-sm file:mr-2 file:px-2.5 file:py-1 file:rounded-box file:border file:border-rule-strong file:bg-surface file:text-sm file:font-semibold disabled:opacity-50"
            />
          </label>
          <Field label="Backup passphrase">
            <Input
              type="password"
              value={restorePassphrase}
              autoComplete="current-password"
              disabled={sampleMode || restoreBusy}
              onChange={(e) => {
                setRestoreFormError(null);
                setRestorePassphrase(e.target.value);
              }}
            />
          </Field>
          <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={sampleMode || restoreBusy}
              icon={<Upload />}
            >
              Restore from encrypted backup
            </Button>
            {sampleMode && (
              <span className="text-sm text-ink-muted">
                Not available in sample mode. Leave sample mode to restore real data.
              </span>
            )}
          </div>
        </form>
        {restoreFormError && (
          <Callout tone="error" role="alert">
            {restoreFormError}
          </Callout>
        )}
      </div>

      {showCliCommands && (
        <div className="rounded-box border border-rule bg-surface-sunken p-2.5 space-y-1 text-sm text-ink-muted leading-relaxed">
          <div className="flex items-start gap-1.5 text-ink font-semibold">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>Restoring on a new machine</span>
          </div>
          <p>
            Install Chavanni, then run{" "}
            <span className="font-mono-code text-ink">
              uv run chavanni restore &lt;file&gt;
            </span>{" "}
            and enter the passphrase. In Docker:{" "}
            <span className="font-mono-code text-ink">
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
            <span className="font-mono-code text-ink">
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
        mayHaveScheduler={showCliCommands}
        onConfirm={confirmRestoreUpload}
        onClose={() => {
          setRestoreDialogOpen(false);
          setRestoreDialogError(null);
          setRestorePassphrase("");
        }}
      />
    </Card>
  );
};
