import { RotateCcw } from "../ui/icons";
import React, { useEffect, useState } from "react";
import { Button, Callout, Checkbox, Dialog } from "../ui";

export interface RestoreConfirmDialogProps {
  open: boolean;
  title: string;
  sourceName: string;
  mode: "db-only" | "bundle" | "encrypted-full";
  busy: boolean;
  error: string | null;
  /** The scheduler can be its own process (Docker, systemd), which blocks a restore. */
  mayHaveScheduler: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export const RestoreConfirmDialog: React.FC<RestoreConfirmDialogProps> = ({
  open,
  title,
  sourceName,
  mode,
  busy,
  error,
  mayHaveScheduler,
  onConfirm,
  onClose,
}) => {
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmed(false);
    }
  }, [open]);

  const isFullState = mode === "bundle" || mode === "encrypted-full";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={title}
      description={<span className="font-mono-code break-all">{sourceName}</span>}
      className="max-w-lg"
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!confirmed}
            loading={busy}
            icon={<RotateCcw />}
            onClick={onConfirm}
          >
            {busy ? "Restoring…" : "Restore backup"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2.5 text-sm text-ink-muted leading-relaxed">
          <p>
            {isFullState ? (
              <>
                This will replace your current <strong className="text-ink">database, master key, configuration, and raw statement files</strong>{" "}
                with the contents of this backup.
              </>
            ) : (
              <>
                This will replace your current <strong className="text-ink">database</strong>{" "}
                with this backup. Your master key, <span className="font-mono-code">config.toml</span>, and raw statement files will remain unchanged.
              </>
            )}
          </p>
          <div className="rounded-box border border-rule bg-surface-sunken px-3 py-2 text-sm">
            <strong className="text-ink">Safety net:</strong> Before replacing anything,
            Chavanni saves a copy of your current data under{" "}
            <span className="font-mono-code text-ink">backups/pre-restore/</span> so
            you can undo this restore later. Other active sessions will be signed out.
          </div>
          {mayHaveScheduler && (
            <p>
              If the scheduler runs separately, stop it first and start it again afterwards. With
              Docker, use{" "}
              <span className="font-mono-code text-ink">
                docker compose stop scheduler
              </span>
              . With systemd, use{" "}
              <span className="font-mono-code text-ink">
                systemctl --user stop chavanni-scheduler
              </span>
              .
            </p>
          )}
        </div>

        {error && <Callout tone="error">{error}</Callout>}

        <Checkbox
          className="rounded-box border border-rule bg-surface px-3 py-2.5"
          checked={confirmed}
          disabled={busy}
          onCheckedChange={setConfirmed}
          label={
            <>
              I understand this will replace my current data with{" "}
              <span className="font-mono-code">{sourceName}</span>.
            </>
          }
        />
      </div>
    </Dialog>
  );
};
