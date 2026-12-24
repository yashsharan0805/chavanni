import type { ColumnDef } from "@tanstack/react-table";
import React, { useMemo } from "react";
import type { components } from "../../api/schema";
import { LedgerTable } from "../common/LedgerTable";
import { Money } from "../money/Money";
import { Badge, type Tone } from "../ui";

type LookThroughResponse = components["schemas"]["LookThroughResponse"];
type FundLookThroughDto = components["schemas"]["FundLookThroughDto"];

function statusTone(status: string): Tone {
  if (status === "covered") {
    return "gain";
  }
  if (status === "partial") {
    return "highlight";
  }
  return "warning";
}

/** Fund and ETF disclosure table, including each fund's "not in shares" part. */
export const FundLookThroughTable: React.FC<{ data: LookThroughResponse; privacy: boolean }> = ({ data, privacy }) => {
  const fundColumns = useMemo<ColumnDef<FundLookThroughDto, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Fund / ETF",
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
          <span className="text-sm">{row.original.asset_class}</span>
        ),
      },
      {
        id: "market_value",
        accessorFn: (r) => (r.market_value === null ? -1 : Number(r.market_value)),
        header: "Market Value",
        cell: ({ row }) => (
          <Money value={row.original.market_value} privacy={privacy} decimals={2} />
        ),
      },
      {
        accessorKey: "status",
        header: "Looks through",
        cell: ({ row }) => (
          <div className="space-y-0.5">
            <Badge tone={statusTone(row.original.status)}>
              {row.original.status === "covered"
                ? "Covered"
                : row.original.status === "partial"
                ? "Partial"
                : "Uncovered"}
            </Badge>
            {row.original.status !== "covered" && row.original.reason_label && (
              <div className="text-xs text-ink-muted max-w-[240px] leading-snug">
                {row.original.reason_label}
                {row.original.reason_detail ? ` — ${row.original.reason_detail}` : ""}
              </div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "disclosure_month",
        header: "Disclosure",
        cell: ({ row }) => (
          <span className="font-mono-figure text-xs">
            {row.original.disclosure_month ?? "—"}
          </span>
        ),
      },
      {
        id: "listed_weight_pct",
        accessorFn: (r) => (r.listed_weight_pct === null ? -1 : Number(r.listed_weight_pct)),
        header: "Listed %",
        cell: ({ row }) => (
          <span>{row.original.listed_weight_pct !== null ? `${row.original.listed_weight_pct}%` : "—"}</span>
        ),
      },
      {
        id: "share_weight_pct",
        accessorFn: (r) => (r.share_weight_pct === null ? -1 : Number(r.share_weight_pct)),
        header: "Shares %",
        cell: ({ row }) => (
          <span>{row.original.share_weight_pct !== null ? `${row.original.share_weight_pct}%` : "—"}</span>
        ),
      },
      {
        id: "not_in_shares",
        accessorFn: (r) =>
          r.not_in_shares_value === null ? -1 : Number(r.not_in_shares_value),
        header: "Not in shares (listed)",
        cell: ({ row }) => (
          <div className="text-right">
            {row.original.not_in_shares_value !== null ? (
              <>
                <Money value={row.original.not_in_shares_value} privacy={privacy} decimals={2} />
                <div className="text-xs text-ink-muted">
                  {row.original.not_in_shares_weight_pct}% of the fund
                </div>
                {row.original.trust_units_value !== null &&
                  Number(row.original.trust_units_value) > 0 && (
                    <div className="text-xs text-ink-muted">
                      incl. trust units{" "}
                      <Money
                        value={row.original.trust_units_value}
                        privacy={privacy}
                        decimals={2}
                      />{" "}
                      ({row.original.trust_units_weight_pct}%)
                    </div>
                  )}
              </>
            ) : (
              "—"
            )}
          </div>
        ),
      },
    ],
    [privacy]
  );

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          Fund &amp; ETF look-through ({data.funds.length})
        </h2>
        <span className="text-xs text-ink-muted">
          Disclosure month per fund and the rest not in shares
        </span>
      </div>
      <LedgerTable
        data={data.funds}
        columns={fundColumns}
        searchPlaceholder="Search fund, class, disclosure month or reason…"
        numericColumnIds={[
          "market_value",
          "listed_weight_pct",
          "share_weight_pct",
          "not_in_shares",
        ]}
      />
    </section>
  );
};
