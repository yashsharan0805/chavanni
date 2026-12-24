import React, { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type { components } from "../../api/schema";
import { InfoTip } from "../common/InfoTip";
import { LedgerTable } from "../common/LedgerTable";
import { QualityBadge } from "../common/QualityBadge";
import { Money } from "../money/Money";
import { Badge, Button, Card } from "../ui";
import { EvidenceBadge, SaleExpandButton } from "./RuleDetails";
import { RuleDetails } from "./RuleDetails";
import { TaxSpeculativeSection } from "./TaxSpeculativeSection";
import { TaxIncompleteSection } from "./TaxIncompleteSection";
import type { EventEditPayload } from "../../lib/eventEdit";

type GainsResponse = components["schemas"]["GainsResponse"];
type RealizedGainRowDto = components["schemas"]["RealizedGainRowDto"];

export function realizedEmptyMessage(options: {
  rowsFiltered: boolean;
  scopeName: string;
  selectedFy: string;
  hasIncomplete: boolean;
}): string {
  const { rowsFiltered, scopeName, selectedFy, hasIncomplete } = options;
  if (rowsFiltered) {
    return hasIncomplete
      ? `No completed disposals of this asset type in FY ${selectedFy}. Sales with unknown figures are listed below.`
      : `No disposals of this asset type in FY ${selectedFy}.`;
  }
  if (hasIncomplete) {
    return `No completed realized disposals for ${scopeName} in FY ${selectedFy}. Sales with unknown figures are listed below.`;
  }
  return `No realized disposals for ${scopeName} in FY ${selectedFy}. Import a statement or add a sale to see gains and tax here.`;
}

export const TaxRealizedTab: React.FC<{
  gains: GainsResponse;
  privacy: boolean;
  selectedFy: string;
  scopeName: string;
  expandedSaleKey: string | null;
  rowsFiltered: boolean;
  expandedSpecKey: string | null;
  setExpandedSpecKey: React.Dispatch<React.SetStateAction<string | null>>;
  costEntryKey: string | null;
  setCostEntryKey: React.Dispatch<React.SetStateAction<string | null>>;
  costEntryBusy: boolean;
  setCostEntryBusy: React.Dispatch<React.SetStateAction<boolean>>;
  onEditEvent: (eventId: number, payload: EventEditPayload) => Promise<void>;
  onOpenTaxClass: (instrumentId: number) => void;
}> = ({
  gains,
  privacy,
  selectedFy,
  scopeName,
  expandedSaleKey,
  rowsFiltered,
  expandedSpecKey,
  setExpandedSpecKey,
  costEntryKey,
  setCostEntryKey,
  costEntryBusy,
  setCostEntryBusy,
  onEditEvent,
  onOpenTaxClass,
}) => {
  const realizedColumns = useMemo<ColumnDef<RealizedGainRowDto, unknown>[]>(
    () => [
      {
        accessorKey: "sell_date",
        header: "Sell date",
        cell: ({ row }) => {
          const r = row.original;
          const rowKey = `${r.sell_event_id}-${r.lot_id}`;
          return (
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <SaleExpandButton
                rowKey={rowKey}
                instrumentName={r.instrument_name}
                sellDate={r.sell_date}
              />
              <span className="font-mono-figure text-sm">{r.sell_date}</span>
            </span>
          );
        },
      },
      {
        accessorKey: "acq_date",
        header: "Acq date",
        cell: ({ row }) => (
          <span className="font-mono-figure text-sm whitespace-nowrap">
            {row.original.acq_date}
          </span>
        ),
      },
      {
        accessorKey: "instrument_name",
        header: "Instrument",
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div>
              <div className="font-semibold">{r.instrument_name}</div>
              {(r.kind === "mutual_fund" || r.kind === "etf" || (r.isin ?? "").startsWith("INF")) && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => onOpenTaxClass(r.instrument_id)}
                  className="mt-0.5"
                  aria-label={`Tax class for ${r.instrument_name}`}
                >
                  Tax class…
                </Button>
              )}
              <div className="text-xs text-ink-muted flex flex-wrap items-center gap-1.5">
                <span>
                  {r.holding_days}d · {r.term}
                  {r.holding_from !== r.acq_date && <> · from {r.holding_from}</>}
                </span>
                <QualityBadge quality={r.quality} subject={`Sale of ${r.instrument_name} on ${r.sell_date}`} compact />
                {r.scheme_basis_source === "user" && (
                  <Badge>Class set by you</Badge>
                )}
                {r.bonus_stripping_loss_ignored !== "0.00" && (
                  <span className="inline-flex items-center gap-1 text-xs">
                    Loss ignored{" "}
                    <Money value={r.bonus_stripping_loss_ignored} privacy={privacy} decimals={2} />
                  </span>
                )}
                {r.bonus_stripping_cost_adjustment !== "0.00" && (
                  <span className="inline-flex items-center gap-1 text-xs">
                    Bonus cost +{" "}
                    <Money value={r.bonus_stripping_cost_adjustment} privacy={privacy} decimals={2} />
                  </span>
                )}
                {r.bonus_stripping_unallocated_loss !== "0.00" && (
                  <span className="inline-flex items-center gap-1 text-xs">
                    Loss ignored, not added to a lot — check cost by hand (
                    <Money
                      value={r.bonus_stripping_unallocated_loss}
                      privacy={privacy}
                      decimals={2}
                    />
                    )
                  </span>
                )}
                {r.grandfathered && (
                  <Badge tone="highlight">
                    2018 Grandfathered
                    <InfoTip term="GRANDFATHERING" />
                  </Badge>
                )}
                {(r.fmv_2018_source === "user" ||
                  (r.rule_note ?? "").toLowerCase().includes("entered by you")) && (
                  <Badge tone="highlight">2018 value entered by you</Badge>
                )}
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: "section",
        header: "Section",
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="flex flex-col items-start gap-1">
              <Badge variant="outline" mono>
                {r.section_label ?? r.section}
              </Badge>
              <EvidenceBadge evidence={r.rule_evidence} unsupported={r.unsupported} />
            </div>
          );
        },
      },
      {
        id: "units",
        accessorFn: (r) => Number(r.units),
        header: "Units",
        cell: ({ row }) => Number(row.original.units).toFixed(3),
      },
      {
        id: "cost_of_acquisition",
        accessorFn: (r) => Number(r.cost_of_acquisition),
        header: "Cost (₹)",
        cell: ({ row }) => (
          <Money value={row.original.cost_of_acquisition} privacy={privacy} decimals={2} />
        ),
      },
      {
        id: "sale_consideration",
        accessorFn: (r) => Number(r.sale_consideration),
        header: "Proceeds (₹)",
        cell: ({ row }) => (
          <Money value={row.original.sale_consideration} privacy={privacy} decimals={2} />
        ),
      },
      {
        id: "gain",
        accessorFn: (r) => Number(r.gain),
        header: "Gain (₹)",
        cell: ({ row }) => (
          <div className="flex flex-col items-end gap-0.5">
            <span className="font-semibold">
              <Money value={row.original.gain} privacy={privacy} decimals={2} signed showArrow />
            </span>
            {row.original.unsupported && (
              <span className="text-2xs font-semibold text-warning whitespace-nowrap">
                Unsupported{row.original.upper_limit ? " · upper limit" : ""}
              </span>
            )}
          </div>
        ),
      },
    ],
    [privacy, onOpenTaxClass]
  );

  const incompleteRows = gains?.incomplete_rows ?? [];
  return (
    <>
        <LedgerTable
          data={gains.rows}
          columns={realizedColumns}
          searchPlaceholder="Filter realized disposals…"
          emptyMessage={realizedEmptyMessage({
            rowsFiltered,
            scopeName,
            selectedFy,
            hasIncomplete: incompleteRows.length > 0,
          })}
          numericColumnIds={["units", "cost_of_acquisition", "sale_consideration", "gain"]}
          getRowId={(r) => `${r.sell_event_id}-${r.lot_id}`}
          isRowExpanded={(r) => expandedSaleKey === `${r.sell_event_id}-${r.lot_id}`}
          renderExpandedRow={(r) => {
            const rowKey = `${r.sell_event_id}-${r.lot_id}`;
            return (
              <div id={`sale-details-${rowKey}`}>
                <RuleDetails
                  rules={r.rules}
                  assumptions={r.assumptions}
                  ruleVersion={r.rule_version}
                  costSource={r.cost_source}
                  unsupported={r.unsupported}
                  upperLimit={r.upper_limit}
                  unsupportedNote={r.unsupported_note}
                  ruleNote={r.rule_note}
                  quality={r.quality}
                  privacy={privacy}
                />
              </div>
            );
          }}
          footerRow={
            gains.rows.length > 0 ? (
              <tr>
                <td>Total ({gains.rows.length})</td>
                <td />
                <td />
                <td />
                <td className="num">—</td>
                <td className="num">
                  <Money
                    value={gains.rows.reduce((s, r) => s + Number(r.cost_of_acquisition), 0)}
                    privacy={privacy}
                    decimals={2}
                  />
                </td>
                <td className="num">
                  <Money
                    value={gains.rows.reduce((s, r) => s + Number(r.sale_consideration), 0)}
                    privacy={privacy}
                    decimals={2}
                  />
                </td>
                <td className="num">
                  <Money
                    value={gains.rows.reduce((s, r) => s + Number(r.gain), 0)}
                    privacy={privacy}
                    decimals={2}
                    signed
                    showArrow
                  />
                </td>
              </tr>
            ) : undefined
          }
        />

      {(gains.section_totals ?? []).length > 0 && (
        <section className="space-y-2" aria-labelledby="section-totals-heading">
          <h3 id="section-totals-heading" className="text-md font-semibold">
            Totals by section and rate
          </h3>
          <Card className="overflow-x-auto" tabIndex={0}>
            <table className="cv-ledger-table">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Rate</th>
                  <th className="num">Rows</th>
                  <th className="num">Sale value</th>
                  <th className="num">Cost</th>
                  <th className="num">Expenses</th>
                  <th className="num">Gain</th>
                </tr>
              </thead>
              <tbody>
                {(gains.section_totals ?? []).map((t) => (
                  <tr key={`${t.section}-${t.rate_label}`}>
                    <td>{t.section_label}</td>
                    <td>{t.rate_label}</td>
                    <td className="num">{t.rows_count}</td>
                    <td className="num">
                      <Money value={t.sale_consideration} privacy={privacy} decimals={2} />
                    </td>
                    <td className="num">
                      <Money value={t.cost_of_acquisition} privacy={privacy} decimals={2} />
                    </td>
                    <td className="num">
                      <Money value={t.transfer_expenses} privacy={privacy} decimals={2} />
                    </td>
                    <td className="num font-semibold">
                      <Money value={t.gain} privacy={privacy} decimals={2} signed showArrow />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </section>
      )}

      {gains.speculative_rows_count > 0 && (
        <TaxSpeculativeSection
          gains={gains}
          privacy={privacy}
          rowsFiltered={rowsFiltered}
          expandedSpecKey={expandedSpecKey}
          setExpandedSpecKey={setExpandedSpecKey}
        />
      )}
      {incompleteRows.length > 0 && (
        <TaxIncompleteSection
          incompleteRows={incompleteRows}
          privacy={privacy}
          costEntryKey={costEntryKey}
          setCostEntryKey={setCostEntryKey}
          costEntryBusy={costEntryBusy}
          setCostEntryBusy={setCostEntryBusy}
          onEditEvent={onEditEvent}
        />
      )}
    </>
  );
};
