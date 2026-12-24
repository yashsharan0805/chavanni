import { AlertTriangle, CheckCircle2, Upload } from "../components/ui/icons";
import React, { useMemo, useState } from "react";
import type { components } from "../api/schema";
import { EmptyState } from "../components/common/EmptyState";
import { Money } from "../components/money/Money";
import { Badge, Button, buttonClass, Callout, Card, SegmentedControl } from "../components/ui";
import { sourceKindLabel } from "../lib/sourceLabels";

type ReconcileRowDto = components["schemas"]["ReconcileRowDto"];
type PossibleDoubleCountDto = components["schemas"]["PossibleDoubleCountDto"];

export interface ReconcilePageProps {
  rows: ReconcileRowDto[];
  doubleCounts?: PossibleDoubleCountDto[];
  privacy: boolean;
  onFixOpeningLot: (row: ReconcileRowDto) => void;
}

export const ReconcilePage: React.FC<ReconcilePageProps> = ({
  rows,
  doubleCounts = [],
  privacy,
  onFixOpeningLot,
}) => {
  const [filter, setFilter] = useState<"all" | "mismatch" | "ok" | "compare">("all");
  const mismatchCount = rows.filter((r) => r.status === "mismatch").length;
  const compareCount = rows.filter((r) => r.status === "can't compare").length;
  const matchedCount = rows.filter((r) => r.status === "match").length;
  const nothingChecked = rows.length === 0;

  const filteredRows = useMemo(() => {
    if (filter === "mismatch") return rows.filter((r) => r.status === "mismatch");
    if (filter === "ok") return rows.filter((r) => r.status === "match");
    if (filter === "compare") return rows.filter((r) => r.status === "can't compare");
    return rows;
  }, [rows, filter]);

  const badgeTone = nothingChecked
    ? "neutral"
    : mismatchCount > 0
    ? "warning"
    : compareCount > 0
    ? "neutral"
    : "gain";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Reconcile statements vs computed ledger
          </h1>
          <p className="text-base text-ink-muted">
            Closing units on CAMS/KFintech/MFCentral and CDSL statements, against the units your transactions
            add up to on that date.
          </p>
        </div>
        <Badge tone={badgeTone}>
          {nothingChecked
            ? "Nothing checked yet"
            : mismatchCount > 0
            ? `${mismatchCount} mismatch${mismatchCount > 1 ? "es" : ""} found`
            : compareCount > 0
            ? `${compareCount} can't compare`
            : "All statements match"}
        </Badge>
      </div>

      {nothingChecked ? (
        <EmptyState
          title="Nothing checked yet"
          action={
            <a
              href="#inbox"
              className={buttonClass("primary", "md")}
            >
              <Upload />
              <span>Import statements</span>
            </a>
          }
        >
          <p>
            Statement closing balances will be compared here with the units your transactions add
            up to, one row per instrument and statement date, with any difference and the value the
            statement reported.
          </p>
          <p className="mt-2">
            Import a CAMS/KFintech/MFCentral mutual fund statement or a CDSL depository statement in Inbox &amp;
            Sync to start checking. Nothing has been checked yet, so no result is good or bad.
          </p>
        </EmptyState>
      ) : (
        <>
          {/* Summary Strip + Filter */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="cv-stats grid grid-cols-2 sm:grid-cols-4 gap-3 w-full sm:w-auto">
              <Card className="px-3.5 py-2.5">
                <div className="text-2xs label-case tracking-wider font-semibold text-ink-muted">
                  Checked
                </div>
                <div className="text-lg font-semibold">{rows.length}</div>
              </Card>
              <Card className="px-3.5 py-2.5">
                <div className="text-2xs label-case tracking-wider font-semibold text-ink-muted">
                  Matched ✓
                </div>
                <div
                  className={`text-lg font-semibold ${
                    matchedCount > 0 ? "text-gain" : "text-ink-muted"
                  }`}
                >
                  {matchedCount}
                </div>
              </Card>
              <Card className="px-3.5 py-2.5">
                <div className="text-2xs label-case tracking-wider font-semibold text-ink-muted">
                  Mismatches
                </div>
                <div
                  className={`text-lg font-semibold ${
                    mismatchCount > 0 ? "text-warning" : "text-ink-muted"
                  }`}
                >
                  {mismatchCount}
                </div>
              </Card>
              <Card className="px-3.5 py-2.5">
                <div className="text-2xs label-case tracking-wider font-semibold text-ink-muted">
                  Can&apos;t compare
                </div>
                <div
                  className={`text-lg font-semibold ${
                    compareCount > 0 ? "text-warning" : "text-ink-muted"
                  }`}
                >
                  {compareCount}
                </div>
              </Card>
            </div>

            <SegmentedControl
              label="Show rows"
              value={filter}
              onValueChange={setFilter}
              items={[
                { value: "all", label: `All (${rows.length})` },
                { value: "mismatch", label: `Mismatches (${mismatchCount})` },
                { value: "ok", label: `Matched (${matchedCount})` },
                { value: "compare", label: `Can't compare (${compareCount})` },
              ]}
            />
          </div>

          {doubleCounts.length > 0 && (
            <div role="alert">
              <Callout tone="warning">
                <span>
                  <strong>
                    {doubleCounts.length} holding{doubleCounts.length === 1 ? " may" : "s may"} be
                    counted twice.
                  </strong>{" "}
                  The same shares appear as your broker&apos;s trades and again as a depository
                  row. To fix it, undo the depository import (Inbox &amp; Sync → Import history),
                  then import the file again: it will settle the broker trades instead of adding
                  units. Chavanni does not change your ledger by itself.
                </span>
              <ul className="mt-2 space-y-1">
                {doubleCounts.map((d) => (
                  <li key={`${d.instrument_id}-${d.depository_event_ids.join("-")}`}>
                    <span className="font-semibold">{d.instrument_name}</span>:{" "}
                    {Number(d.units).toFixed(4)} units · depository import
                    {d.depository_import_ids.length === 1 ? "" : "s"}{" "}
                    {d.depository_import_ids.map((i) => `#${i}`).join(", ") || "—"} ·{" "}
                    {d.depository_accounts.join(", ")} vs {d.broker_accounts.join(", ")}
                  </li>
                ))}
              </ul>
              </Callout>
            </div>
          )}

          {mismatchCount > 0 && (
            <Callout tone="warning">
              <span>
                Mismatches usually indicate a missing opening lot prior to your earliest uploaded
                statement, or an unrecorded stock split/bonus. Click <strong>Inspect / fix →</strong>{" "}
                on any mismatched row to review its lots and transactions.
              </span>
            </Callout>
          )}

          <Card className="overflow-x-auto" tabIndex={0} aria-label="Reconcile statement balances">
            <table className="cv-ledger-table cv-ledger-table-compact text-sm">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Instrument</th>
                  <th>Account</th>
                  <th>As of</th>
                  <th className="num">Statement units</th>
                  <th className="num">Computed units</th>
                  <th className="num">Difference</th>
                  <th className="num">Statement value</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center py-8 text-ink-muted">
                      {rows.length === 0
                        ? "No statements checked yet. Import a CAMS/KFintech/MFCentral mutual fund statement or a CDSL depository statement in Inbox."
                        : "No rows match this filter."}
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((r) => {
                    const diff = Number(r.diff_units);
                    const isMismatch = r.status === "mismatch";
                    const isCompare = r.status === "can't compare";
                    return (
                      <tr
                        key={`${r.account_id}-${r.instrument_id}-${r.as_of}-${r.status}`}
                        className={isMismatch ? "bg-warning-soft/35" : ""}
                      >
                        <td>
                          {isMismatch ? (
                            <Badge tone="warning">
                              <AlertTriangle />
                              Mismatch
                            </Badge>
                          ) : isCompare ? (
                            <Badge tone="neutral">
                              <AlertTriangle />
                              Can&apos;t compare
                            </Badge>
                          ) : (
                            <Badge tone="gain">
                              <CheckCircle2 />
                              Matches
                            </Badge>
                          )}
                        </td>
                        <td className="max-w-[170px]">
                          <div className="font-semibold break-words">{r.instrument_name}</div>
                          <div className="font-mono-code text-xs text-ink-muted">
                            {r.isin || sourceKindLabel(r.source_kind)}
                          </div>
                          {r.transcribed_by_agent && (
                            <span className="inline-block mt-1 px-1.5 py-0.5 text-2xs rounded-box border border-warning/60 bg-warning-soft text-warning font-semibold">
                              Transcribed by an agent
                            </span>
                          )}
                          {r.corporate_action_hint && (
                            <div
                              role="note"
                              className="mt-1.5 p-1.5 rounded-box border border-accent/40 bg-accent/5 text-xs text-ink leading-snug"
                            >
                              {r.corporate_action_hint}
                            </div>
                          )}
                          {r.outside_broker_hint && (
                            <div
                              role="note"
                              className="mt-1.5 p-1.5 rounded-box border border-accent/40 bg-accent/5 text-xs text-ink leading-snug break-words"
                            >
                              {r.outside_broker_hint}
                            </div>
                          )}
                        </td>
                        <td className="text-sm max-w-[220px] break-words">
                          <div>{r.account_label}</div>
                          {((r.breakdown ?? []).length > 0 || r.note) && (
                            <details className="text-xs text-ink-muted mt-0.5">
                              <summary className="cursor-pointer text-accent font-semibold whitespace-nowrap">
                                Details
                              </summary>
                              {(r.breakdown ?? []).length > 0 && (
                                <div className="mt-0.5">
                                  {(r.breakdown ?? [])
                                    .map(
                                      (b) =>
                                        `${b.account_label}${b.as_of ? ` (${b.as_of})` : ""}: ${
                                          b.reported_units != null
                                            ? `${Number(b.reported_units).toFixed(4)} statement, `
                                            : ""
                                        }${Number(b.computed_units).toFixed(4)} ledger`
                                    )
                                    .join(" · ")}
                                </div>
                              )}
                              {r.note && <div className="mt-0.5">{r.note}</div>}
                            </details>
                          )}
                        </td>
                        <td className="font-mono-figure text-sm whitespace-nowrap">{r.as_of}</td>
                        <td className="num">{Number(r.reported_units).toFixed(4)}</td>
                        <td className="num">{Number(r.computed_units).toFixed(4)}</td>
                        <td
                          className={`num font-semibold whitespace-nowrap ${
                            isMismatch ? "text-loss" : "text-ink-muted"
                          }`}
                        >
                          {isCompare
                            ? "—"
                            : isMismatch
                            ? `${diff > 0 ? "▲ +" : "▼ −"}${Math.abs(diff).toFixed(4)}`
                            : "0.0000"}
                        </td>
                        <td className="num">
                          <Money value={r.reported_value} privacy={privacy} />
                        </td>
                        <td className="whitespace-nowrap pr-2">
                          {isMismatch && (
                            <Button variant="link" size="sm" onClick={() => onFixOpeningLot(r)}>
                              Inspect / fix →
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
};
