import React, { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type { components } from "../../api/schema";
import { EmptyState } from "../common/EmptyState";
import { LedgerTable } from "../common/LedgerTable";
import { QualityBadge } from "../common/QualityBadge";
import { Money } from "../money/Money";
import { accountNameWithOwner } from "../../lib/pan";
import { Badge } from "../ui";

type LotDto = components["schemas"]["LotDto"];

export const HoldingsLotsTab: React.FC<{
  lots: LotDto[];
  privacy: boolean;
  onSelectInstrument: (id: number | null) => void;
}> = ({ lots, privacy, onSelectInstrument }) => {
  const lotColumns = useMemo<ColumnDef<LotDto, unknown>[]>(
    () => [
      {
        id: "acq_date",
        accessorFn: (r) => r.acq_date ?? r.recorded_on ?? "",
        header: "Acq date",
        cell: ({ row }) =>
          row.original.acq_date ?? (
            <span>
              <span className="text-ink-muted">Unknown</span>
              {row.original.recorded_on && (
                <span className="block text-xs text-ink-muted">
                  held by {row.original.recorded_on}
                </span>
              )}
            </span>
          ),
      },
      {
        accessorKey: "instrument_name",
        header: "Instrument",
        cell: ({ row }) => (
          <span className="font-semibold flex flex-wrap items-center gap-1.5 max-w-[240px]">
            <span className="truncate">{row.original.instrument_name}</span>
            <QualityBadge
              quality={row.original.quality}
              subject={`${row.original.instrument_name} lot`}
              compact
            />
          </span>
        ),
      },
      {
        accessorKey: "account_label",
        header: "Account",
        cell: ({ row }) => (
          <span>{accountNameWithOwner(row.original.account_label, row.original.owner_pan)}</span>
        ),
      },
      {
        id: "remaining_units",
        accessorFn: (r) => Number(r.remaining_units),
        header: "Open units",
        cell: ({ row }) => Number(row.original.remaining_units).toFixed(3),
      },
      {
        id: "remaining_cost",
        accessorFn: (r) => (r.remaining_cost !== null ? Number(r.remaining_cost) : -1),
        header: "Cost basis",
        cell: ({ row }) =>
          row.original.remaining_cost === null ? (
            <span className="text-ink-muted">—</span>
          ) : (
            <Money value={row.original.remaining_cost} privacy={privacy} />
          ),
      },
      {
        id: "market_value",
        accessorFn: (r) => (r.market_value !== null ? Number(r.market_value) : -1),
        header: "Market value",
        cell: ({ row }) => <Money value={row.original.market_value} privacy={privacy} />,
      },
      {
        id: "holding_days",
        accessorFn: (r) => r.holding_days ?? -1,
        header: "Term",
        cell: ({ row }) =>
          row.original.term_status === null ? (
            <span
              className="text-xs text-ink-muted"
              title={row.original.rule_note ? "Needs a price and a known cost" : "Needs the purchase date"}
            >
              Unknown
            </span>
          ) : (
            <Badge tone={row.original.term_status === "LTCG" ? "gain" : "neutral"}>
              {row.original.term_status} · {row.original.holding_days}d
            </Badge>
          ),
      },
    ],
    [privacy]
  );

  if (lots.length === 0) {
    return (
      <EmptyState title="No open lots yet">
        <p>
          Each purchase or opening balance you import or add will show here as a lot with its
          remaining units, cost basis, purchase date and holding term.
        </p>
        <p className="mt-2">
          Import a statement or add a transaction from Holdings to create your first lot.
        </p>
      </EmptyState>
    );
  }

  return (
    <LedgerTable
      data={lots}
      columns={lotColumns}
      emptyMessage="No lots match this filter."
      getRowId={(r) => `${r.account_id}-${r.lot_id}`}
      selectedRowId={null}
      numericColumnIds={["remaining_units", "remaining_cost", "market_value", "holding_days"]}
      onRowClick={(l) => onSelectInstrument(l.instrument_id)}
    />
  );
};
