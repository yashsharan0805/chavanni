import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { Button, Callout, Card, Checkbox, ConfirmDialog } from "../ui";
import { FileText } from "../ui/icons";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type DeletedFilesResponse = components["schemas"]["DeletedFilesResponse"];
type PreferencesUpdateResponse = components["schemas"]["PreferencesUpdateResponse"];

export interface StatementFilesCardProps {
  summary: SettingsSummaryResponse | null;
  onUpdatePreferences: (prefs: Record<string, string>) => Promise<PreferencesUpdateResponse>;
  onChanged: () => Promise<void>;
}

/** Whether to keep the statement files people import, and deleting the ones already saved. */
export const StatementFilesCard: React.FC<StatementFilesCardProps> = ({
  summary,
  onUpdatePreferences,
  onChanged,
}) => {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const keep = (summary?.preferences?.keep_statements_enabled ?? "true") === "true";
  const count = summary?.raw_statements_count ?? 0;
  const canDelete = count > 0 || (summary?.resolved_inbox_files_count ?? 0) > 0;

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const done = await action();
      setAsking(false);
      setMessage(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  const changeKeep = (next: boolean) =>
    run(async () => {
      await onUpdatePreferences({ keep_statements_enabled: next ? "true" : "false" });
      return next
        ? "Files you import from now on will be kept."
        : "Files you import from now on will not be kept. Files saved earlier are still here.";
    });

  const deleteAll = () =>
    run(async () => {
      const res = await apiJson<DeletedFilesResponse>("/api/settings/statements", {
        method: "DELETE",
      });
      await onChanged();
      const kept = res.kept ?? 0;
      if (kept === 0) return "Saved statements deleted.";
      return `Deleted ${res.deleted} saved ${res.deleted === 1 ? "statement" : "statements"}. Files still in the folder: ${kept}. Chavanni did not save them, an import is using them, or they could not be deleted.`;
    });

  return (
    <Card className="p-5 space-y-3 text-base">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold flex items-center gap-1.5">
          <FileText className="w-4 h-4 text-accent" aria-hidden="true" />
          <span>Original statements</span>
        </h2>
        <p className="text-sm text-ink-muted leading-relaxed">
          The files you import are saved unencrypted under{" "}
          <span className="font-mono-code text-ink break-all">
            {summary?.imports_path || "imports/"}
          </span>
          , readable only by your user account. {summary ? count : "—"}{" "}
          {summary && count === 1 ? "file" : "files"} saved,{" "}
          {summary ? ((summary.raw_statements_size_bytes ?? 0) / 1024).toFixed(1) : "—"} KB. They stay until you
          delete them.
        </p>
      </div>
      <Checkbox
        checked={keep}
        disabled={busy || !summary}
        onCheckedChange={(next) => void changeKeep(next)}
        label={<span className="font-semibold">Keep original statement files after import</span>}
        description="Saved files let you re-read an import later, for example after Chavanni learns to read more from it. If you turn this off, keep your own copy: you would have to upload the file again. Files waiting in the Inbox are kept until you approve or reject them; a rejected item can then not be reopened."
      />
      {canDelete && (
        <Button
          variant="danger-quiet"
          size="sm"
          disabled={busy}
          onClick={() => {
            setError(null);
            setMessage(null);
            setAsking(true);
          }}
        >
          Delete saved statements
        </Button>
      )}
      {message && <Callout tone="success" role="status">{message}</Callout>}
      {error && !asking && <Callout tone="error">{error}</Callout>}
      <ConfirmDialog
        open={asking}
        title="Delete all saved statements?"
        confirmLabel="Delete statements"
        busy={busy}
        error={error}
        onConfirm={() => void deleteAll()}
        onOpenChange={(next) => !next && setAsking(false)}
        tone="danger"
        description={
          <>
            <p>
              <strong>This can&apos;t be undone.</strong> If you may need these files, check that you
              have your own copies first.
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Your holdings, transactions and the option to undo an import stay as they are.</li>
              <li>To re-read one of these imports later, you will have to upload its file again.</li>
              <li>
                Rejected or undone Inbox items can&apos;t be reopened. Items still waiting are not
                affected.
              </li>
              <li>Backups you already made may still contain these files.</li>
            </ul>
          </>
        }
      />
    </Card>
  );
};
