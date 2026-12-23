import React, { useCallback, useEffect, useRef, useState } from "react";
import { Trash2, Upload } from "lucide-react";
import { apiJson } from "../../lib/api";
import type { BrokerRecipeDto } from "../../lib/inbox";
import { ToggleSwitch } from "../common/ToggleSwitch";

function statusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed";
  if (status === "community") return "Community";
  return "Unverified";
}

function statusBadgeClass(status: string): string {
  if (status === "confirmed") {
    return "border-[var(--cv-gain)]/40 bg-[var(--cv-gain-soft)] text-[var(--cv-gain)]";
  }
  if (status === "unverified") {
    return "border-[var(--cv-warning)]/50 bg-[var(--cv-warning-soft)] text-[var(--cv-warning)]";
  }
  return "border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[var(--cv-ink)]";
}

/** Bundled and user-loaded broker recipes (issue #211). */
export const BrokerRecipesCard: React.FC<{ onMessage?: (message: string) => void }> = ({
  onMessage,
}) => {
  const [items, setItems] = useState<BrokerRecipeDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [uploading, setUploading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const markBusy = (id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const load = useCallback(async () => {
    try {
      const rows = await apiJson<BrokerRecipeDto[]>("/api/settings/recipes");
      setItems(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load broker recipes");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleRecipe = async (recipe: BrokerRecipeDto, enabled: boolean) => {
    markBusy(recipe.id, true);
    setError(null);
    try {
      const updated = await apiJson<BrokerRecipeDto>(
        `/api/settings/recipes/${encodeURIComponent(recipe.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        }
      );
      setItems((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      onMessage?.(`${updated.name} ${enabled ? "enabled" : "disabled"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update broker recipe");
    } finally {
      markBusy(recipe.id, false);
    }
  };

  const removeRecipe = async (recipe: BrokerRecipeDto) => {
    markBusy(recipe.id, true);
    setError(null);
    try {
      await apiJson(`/api/settings/recipes/${encodeURIComponent(recipe.id)}`, {
        method: "DELETE",
      });
      setItems((prev) => prev.filter((r) => r.id !== recipe.id));
      onMessage?.(`Removed recipe ${recipe.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove broker recipe");
    } finally {
      markBusy(recipe.id, false);
    }
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const created = await apiJson<BrokerRecipeDto>("/api/settings/recipes", {
        method: "POST",
        body: fd,
      });
      await load();
      onMessage?.(`Loaded recipe ${created.name} (marked Unverified).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load .toml recipe");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="cv-card p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold">Broker Recipes</h2>
          <p className="text-[12px] text-[var(--cv-ink-muted)] mt-0.5">
            Exact-column recipes let supported broker CSV and Excel exports import directly in
            the Inbox. Your own saved column mappings always take priority. User-loaded{" "}
            <span className="font-mono-code">.toml</span> recipes are marked{" "}
            <strong>Unverified</strong> — always check the preview carefully.
          </p>
        </div>
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".toml,text/plain"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUpload(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{uploading ? "Loading…" : "Load .toml recipe"}</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="text-[12px] text-[var(--cv-error)]">
          {error}
        </div>
      )}

      <div className="border border-[var(--cv-rule)] rounded-[2px] overflow-x-auto">
        <table className="cv-ledger-table">
          <thead>
            <tr>
              <th>Recipe</th>
              <th>Status</th>
              <th>Format</th>
              <th>Enabled</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {!loaded ? (
              <tr>
                <td colSpan={5} className="text-center py-4 text-[var(--cv-ink-muted)]">
                  Loading broker recipes…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-center py-4 text-[var(--cv-ink-muted)]">
                  No broker recipes available.
                </td>
              </tr>
            ) : (
              items.map((recipe) => (
                <tr key={recipe.id}>
                  <td className="whitespace-normal">
                    <div className="font-semibold text-[13px]">{recipe.name}</div>
                    {recipe.download_hint && (
                      <div className="text-[11px] text-[var(--cv-ink-muted)]">
                        {recipe.download_hint}
                      </div>
                    )}
                    <div className="text-[11px] font-mono-code text-[var(--cv-ink-muted)] mt-0.5">
                      {recipe.id} · {recipe.source === "bundled" ? "Bundled" : "User-loaded"}
                    </div>
                  </td>
                  <td>
                    <span
                      className={`inline-block px-2 py-0.5 rounded-[2px] border text-[11px] font-semibold ${statusBadgeClass(
                        recipe.status
                      )}`}
                    >
                      {statusLabel(recipe.status)}
                    </span>
                  </td>
                  <td className="text-[12px]">
                    {recipe.file_kind.toUpperCase()} ·{" "}
                    {recipe.kind === "mutual_fund" ? "Mutual funds" : "Shares / ETFs"}
                  </td>
                  <td>
                    <ToggleSwitch
                      checked={recipe.enabled}
                      disabled={busyIds.has(recipe.id)}
                      ariaLabel={`Enable ${recipe.name}`}
                      onChange={(next) => void toggleRecipe(recipe, next)}
                    />
                  </td>
                  <td>
                    {recipe.source === "user" ? (
                      <button
                        type="button"
                        disabled={busyIds.has(recipe.id)}
                        onClick={() => void removeRecipe(recipe)}
                        aria-label={`Remove ${recipe.name}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-error)] disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                        <span>{busyIds.has(recipe.id) ? "Removing…" : "Remove"}</span>
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--cv-ink-muted)]">Bundled</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
