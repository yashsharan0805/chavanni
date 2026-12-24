import React, { useCallback, useEffect, useRef, useState } from "react";
import { Trash2, Upload } from "../ui/icons";
import { apiJson } from "../../lib/api";
import type { BrokerRecipeDto } from "../../lib/inbox";
import { ToggleSwitch } from "../common/ToggleSwitch";
import { Badge, Button, Card } from "../ui";
import type { Tone } from "../ui";

function statusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed";
  if (status === "community") return "Community";
  return "Unverified";
}

function statusTone(status: string): Tone {
  if (status === "confirmed") return "gain";
  if (status === "unverified") return "warning";
  return "neutral";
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
    <Card className="p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-md font-semibold">Broker Recipes</h2>
          <p className="text-sm text-ink-muted mt-0.5">
            Exact-column recipes let supported broker CSV and Excel exports import directly in
            the Inbox. Your own saved column mappings always take priority. User-loaded{" "}
            <span className="font-mono-code">.toml</span> recipes are marked{" "}
            <strong>Unverified</strong> — always check the preview carefully.{" "}
            <a
              href="https://github.com/shantanugoel/chavanni/blob/main/docs/extending/recipes.md"
              target="_blank"
              rel="noopener noreferrer"
              className="underline text-accent"
            >
              How to build a recipe
            </a>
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
          <Button
            icon={<Upload />}
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? "Loading…" : "Load .toml recipe"}
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="text-sm text-error">
          {error}
        </div>
      )}

      <div className="border border-rule rounded-box overflow-x-auto">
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
                <td colSpan={5} className="text-center py-4 text-ink-muted">
                  Loading broker recipes…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-center py-4 text-ink-muted">
                  No broker recipes available.
                </td>
              </tr>
            ) : (
              items.map((recipe) => (
                <tr key={recipe.id}>
                  <td className="whitespace-normal">
                    <div className="font-semibold text-base">{recipe.name}</div>
                    {recipe.download_hint && (
                      <div className="text-xs text-ink-muted">
                        {recipe.download_hint}
                      </div>
                    )}
                    <div className="text-xs font-mono-code text-ink-muted mt-0.5">
                      {recipe.id} · {recipe.source === "bundled" ? "Bundled" : "User-loaded"}
                    </div>
                  </td>
                  <td>
                    <Badge tone={statusTone(recipe.status)}>
                      {statusLabel(recipe.status)}
                    </Badge>
                  </td>
                  <td className="text-sm">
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
                      <Button
                        variant="danger-quiet"
                        size="sm"
                        icon={<Trash2 />}
                        disabled={busyIds.has(recipe.id)}
                        onClick={() => void removeRecipe(recipe)}
                        aria-label={`Remove ${recipe.name}`}
                      >
                        {busyIds.has(recipe.id) ? "Removing…" : "Remove"}
                      </Button>
                    ) : (
                      <span className="text-xs text-ink-muted">Bundled</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
};
