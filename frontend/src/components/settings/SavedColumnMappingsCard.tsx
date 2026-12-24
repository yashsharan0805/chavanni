import React, { useCallback, useEffect, useState } from "react";
import { Trash2 } from "../ui/icons";
import { apiJson } from "../../lib/api";
import type { SavedColumnMapping } from "../../lib/inbox";
import { formatIstDate } from "../../lib/istDate";
import { Button, Callout, Card } from "../ui";

/** Saved column mappings (issue #40): the next file with those columns uses them. */
export const SavedColumnMappingsCard: React.FC<{ onMessage?: (message: string) => void }> = ({
  onMessage,
}) => {
  const [items, setItems] = useState<SavedColumnMapping[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const rows = await apiJson<SavedColumnMapping[]>("/api/imports/mapping/saved");
      setItems(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load saved mappings");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      await apiJson(`/api/imports/mapping/saved/${id}`, { method: "DELETE" });
      await load();
      onMessage?.("Saved column mapping deleted.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the saved mapping");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="p-5 space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Saved Column Mappings</h2>
        <p className="text-sm text-ink-muted mt-0.5">
          Mappings saved when a CSV or Excel file is imported with “Match the columns yourself”.
          A later file with the same columns in the same order offers the saved mapping. Delete one
          to ask for its columns and answers again.
        </p>
      </div>
      {error && <Callout tone="error">{error}</Callout>}
      <div className="border border-rule rounded-box overflow-x-auto">
        <table className="cv-ledger-table">
          <thead>
            <tr>
              <th>Columns</th>
              <th>File</th>
              <th>Holdings</th>
              <th>Saved</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {!loaded ? (
              <tr>
                <td colSpan={5} className="text-center py-4 text-ink-muted">
                  Loading saved mappings…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-center py-4 text-ink-muted">
                  No saved column mappings yet.
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id}>
                  <td className="whitespace-normal text-sm">{item.columns.join(", ")}</td>
                  <td>{item.file_kind === "excel" ? "Excel" : "CSV"}</td>
                  <td>
                    {item.kind === "mutual_fund"
                      ? "Mutual funds"
                      : item.kind === "shares_etf"
                      ? "Shares or ETFs"
                      : "—"}
                  </td>
                  <td className="font-mono-figure text-sm">
                    {formatIstDate(item.created_at)}
                  </td>
                  <td>
                    <Button
                      variant="danger-quiet"
                      size="sm"
                      icon={<Trash2 />}
                      disabled={busyId === item.id}
                      onClick={() => void remove(item.id)}
                      aria-label={`Delete saved mapping for ${item.columns.join(", ")}`}
                    >
                      {busyId === item.id ? "Deleting…" : "Delete"}
                    </Button>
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
