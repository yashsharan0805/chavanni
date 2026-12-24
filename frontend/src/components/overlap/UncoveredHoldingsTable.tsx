import type { ColumnDef } from "@tanstack/react-table";
import React, { useMemo } from "react";
import type { components } from "../../api/schema";
import { LedgerTable } from "../common/LedgerTable";
import { Money } from "../money/Money";
import { Card } from "../ui";

type LookThroughResponse = components["schemas"]["LookThroughResponse"];
type UncoveredHoldingDto = components["schemas"]["UncoveredHoldingDto"];

/** Uncovered holdings: every one with its value and reason. */
export const UncoveredHoldingsTable: React.FC<{ data: LookThroughResponse; privacy: boolean }> = ({ data, privacy }) => {
  const uncoveredColumns = useMemo<ColumnDef<UncoveredHoldingDto, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Holding",
        cell: ({ row }) => (
          <div>
            <div className="font-semibold">{row.original.name}</div>
            <div className="font-mono-figure text-xs text-ink-muted">
              <span className="font-mono-code">{row.original.isin ?? "No ISIN"}</span> · {row.original.kind}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "asset_class",
        header: "Class",
        cell: ({ row }) => (
          <span className="text-sm text-ink-muted">{row.original.asset_class}</span>
        ),
      },
      {
        id: "value",
        accessorFn: (r) => (r.value === null ? -1 : Number(r.value)),
        header: "Value",
        cell: ({ row }) => <Money value={row.original.value} privacy={privacy} decimals={2} />,
      },
      {
        accessorKey: "reason_label",
        header: "Reason",
        cell: ({ row }) => (
          <div>
            <div className="font-semibold">{row.original.reason_label}</div>
            {row.original.reason_detail && (
              <div className="text-xs text-ink-muted leading-snug max-w-[360px]">
                {row.original.reason_detail}
              </div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "disclosure_month",
        header: "Disclosure",
        cell: ({ row }) => (
          <span className="font-mono-figure text-xs text-ink-muted">
            {row.original.disclosure_month ?? "—"}
          </span>
        ),
      },
    ],
    [privacy]
  );

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          Uncovered holdings ({data.uncovered_holdings.length})
        </h2>
        <span className="text-xs text-ink-muted">
          Left out of covered value; still in the total base
        </span>
      </div>
      {data.uncovered_holdings.length > 0 ? (
        <LedgerTable
          data={data.uncovered_holdings}
          columns={uncoveredColumns}
          searchPlaceholder="Search uncovered holdings, reasons, or disclosure month…"
          numericColumnIds={["value"]}
          renderCards={(rows) => (
            <div className="space-y-2" data-testid="uncovered-holdings-cards">
              {rows.length === 0 ? (
                <Card className="p-4 text-center text-sm text-ink-muted">
                  No matching records.
                </Card>
              ) : (
                rows.map((u) => (
                  <Card as="article"
                    key={`${u.name}-${u.kind}-${u.isin ?? ""}`}
                    className="p-3 space-y-1.5 text-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold break-words">{u.name}</div>
                        <div className="font-mono-figure text-xs text-ink-muted break-all">
                          <span className="font-mono-code">{u.isin ?? "No ISIN"}</span> · {u.kind}
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-semibold">
                        <Money value={u.value} privacy={privacy} decimals={2} />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-muted">
                      <span>Class: <span className="text-ink">{u.asset_class}</span></span>
                      <span>
                        Disclosure:{" "}
                        <span className="font-mono-figure text-ink">
                          {u.disclosure_month ?? "—"}
                        </span>
                      </span>
                    </div>
                    <div>
                      <div className="font-semibold">{u.reason_label}</div>
                      {u.reason_detail && (
                        <div className="text-sm text-ink-muted leading-snug break-words">
                          {u.reason_detail}
                        </div>
                      )}
                    </div>
                  </Card>
                ))
              )}
            </div>
          )}
        />
      ) : (
        <Card className="p-4 text-sm text-ink-muted">
          All priced holdings in the base are covered.
        </Card>
      )}
    </section>
  );
};
