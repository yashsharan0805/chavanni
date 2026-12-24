import React, { useMemo } from "react";
import type { components } from "../../api/schema";
import { InfoTip } from "../common/InfoTip";
import { Card } from "../ui";

type LookThroughResponse = components["schemas"]["LookThroughResponse"];

function overlapCellStyle(pct: number, isSelf: boolean): string {
  if (isSelf) {
    return "bg-surface-sunken text-ink-muted";
  }
  if (pct >= 40) {
    return "font-semibold text-loss bg-loss-soft";
  }
  if (pct >= 20) {
    return "font-semibold text-warning bg-warning-soft";
  }
  if (pct > 0) {
    return "text-accent bg-accent-soft/50";
  }
  return "text-ink-muted";
}

/** SEBI Feb-2026 Pairwise Overlap Matrix Heatmap. */
export const OverlapMatrix: React.FC<{ data: LookThroughResponse }> = ({ data }) => {
  const overlapLookup = useMemo(() => {
    const map = new Map<string, { pct: string; common: number }>();
    for (const c of data.overlap_matrix) {
      map.set(`${c.scheme_a_id}:${c.scheme_b_id}`, {
        pct: c.overlap_pct,
        common: c.common_stocks,
      });
    }
    return map;
  }, [data.overlap_matrix]);

  // Unique schemes in the overlap matrix, in a stable order.
  const schemes = useMemo(() => {
    const found = new Map<number, string>();
    for (const c of data.overlap_matrix) {
      if (!found.has(c.scheme_a_id)) found.set(c.scheme_a_id, c.scheme_a_name);
      if (!found.has(c.scheme_b_id)) found.set(c.scheme_b_id, c.scheme_b_name);
    }
    return Array.from(found.entries())
      .map(([instrument_id, name]) => ({ instrument_id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data.overlap_matrix]);

  if (schemes.length === 0) return null;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold flex items-center gap-1.5">
          <span>Mutual Fund Pairwise Overlap Matrix (SEBI Σ min(wA, wB))</span>
          <InfoTip term="SEBI_OVERLAP" />
        </h2>
        <div className="flex items-center gap-2 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-swatch bg-accent-soft border border-rule" />
            &lt;20%
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-swatch bg-warning-soft border border-warning/40" />
            20–39%
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-swatch bg-loss-soft border border-loss/40" />
            ≥40% high
          </span>
        </div>
      </div>

      <Card className="overflow-x-auto" tabIndex={0}>
        <table className="cv-ledger-table">
          <thead>
            <tr>
              <th>Scheme</th>
              {schemes.map((s) => (
                <th
                  key={s.instrument_id}
                  title={s.name}
                  className="num max-w-[150px] truncate"
                >
                  {s.name.split(" - ")[0]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {schemes.map((sa) => (
              <tr key={sa.instrument_id}>
                <td className="font-semibold max-w-[230px] truncate" title={sa.name}>
                  {sa.name}
                </td>
                {schemes.map((sb) => {
                  const cell = overlapLookup.get(`${sa.instrument_id}:${sb.instrument_id}`);
                  const pctNum = cell ? Number(cell.pct) : 0;
                  const isSelf = sa.instrument_id === sb.instrument_id;
                  return (
                    <td
                      key={sb.instrument_id}
                      className={`num motion-colors ${overlapCellStyle(pctNum, isSelf)}`}
                      title={
                        isSelf
                          ? `Disclosed equity holdings sum: ${cell?.pct || "0"}%`
                          : cell
                          ? `${cell.common} common stocks (${cell.pct}% overlap)`
                          : undefined
                      }
                    >
                      {isSelf ? (
                        <span className="text-xs">Self ({cell?.pct ?? "100"}%)</span>
                      ) : cell ? (
                        `${cell.pct}%`
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </section>
  );
};
