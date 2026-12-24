import React, { useContext } from "react";
import type { components } from "../../api/schema";
import { CostEntryForm } from "../holdings/CostEntryForm";
import { QualityBadge, QualityUiContext } from "../common/QualityBadge";
import { Money } from "../money/Money";
import { Badge, Button, Card } from "../ui";
import { RuleDetails } from "./RuleDetails";
import type { EventEditPayload } from "../../lib/eventEdit";

type IncompleteGainRowDto = components["schemas"]["IncompleteGainRowDto"];

export const TaxIncompleteSection: React.FC<{
  incompleteRows: IncompleteGainRowDto[];
  privacy: boolean;
  costEntryKey: string | null;
  setCostEntryKey: React.Dispatch<React.SetStateAction<string | null>>;
  costEntryBusy: boolean;
  setCostEntryBusy: React.Dispatch<React.SetStateAction<boolean>>;
  onEditEvent: (eventId: number, payload: EventEditPayload) => Promise<void>;
}> = ({
  incompleteRows,
  privacy,
  costEntryKey,
  setCostEntryKey,
  costEntryBusy,
  setCostEntryBusy,
  onEditEvent,
}) => {
  const qualityUi = useContext(QualityUiContext);
  return (
        <section className="space-y-2" aria-labelledby="needs-cost-heading">
          <h3 id="needs-cost-heading" className="text-md font-semibold">
            Sales needing details ({incompleteRows.length})
          </h3>
          <Card as="ul" className="divide-y divide-rule">
            {incompleteRows.map((r: IncompleteGainRowDto, index) => {
              const key = `${r.sell_event_id}-${r.lot_id}-${index}`;
              const open = costEntryKey === key && !!r.lot_event;
              const sgbProblem = (r.quality_reasons ?? []).includes("sgb_maturity_unknown");
              const needsCost =
                r.status === "needs_cost" ||
                r.status === "needs_purchase_date" ||
                r.status === "needs_cost_and_purchase_date" ||
                r.status === "needs_sgb_details_and_cost";
              return (
                <li key={key} className="p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-[12rem] flex-1">
                      <div className="font-semibold text-base">{r.instrument_name}</div>
                      <div className="text-sm text-ink-muted">
                        Sold <span className="font-mono-figure">{r.sell_date}</span> · {r.account_label}
                        {r.acq_date ? ` · bought ${r.acq_date}` : ""}
                      </div>

                    </div>
                    <div className="text-base tabular-nums text-right">
                      <div>{Number(r.units).toFixed(3)} units</div>
                      <div className="text-ink-muted">
                        Proceeds{" "}
                        {r.sale_consideration == null ? (
                          <span title="No sale price is known">unknown</span>
                        ) : (
                          <Money value={r.sale_consideration} privacy={privacy} decimals={2} />
                        )}
                      </div>
                      {r.status === "work_this_out_by_hand" && (
                        <div className="text-ink-muted">
                          Cost{" "}
                          {r.actual_cost == null ? (
                            <span>unknown</span>
                          ) : (
                            <Money value={r.actual_cost} privacy={privacy} decimals={2} />
                          )}
                          {" · "}Gain{" "}
                          {r.gain == null ? (
                            <span>unknown</span>
                          ) : (
                            <Money value={r.gain} privacy={privacy} decimals={2} signed />
                          )}
                        </div>
                      )}
                    </div>
                    {r.unsupported && r.status !== "work_this_out_by_hand" && (
                      <Badge tone="warning">
                        {r.status === "nps_tax_unsupported"
                          ? r.unsupported_note || "NPS tax isn't supported yet"
                          : `Unsupported${r.upper_limit ? " · upper limit" : ""}`}
                      </Badge>
                    )}
                    <QualityBadge
                      quality={r.quality}
                      subject={`Sale of ${r.instrument_name} on ${r.sell_date}`}
                    />
                    {r.status === "needs_earlier_purchase" ? (
                      <span className="text-sm text-ink-muted max-w-[14rem]">
                        Import the earlier statement or add the purchase in Holdings
                      </span>
                    ) : r.status === "needs_sale_price" && !sgbProblem ? (
                      <span className="text-sm text-ink-muted max-w-[14rem]">
                        Import your broker&apos;s tradebook for the price
                      </span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {sgbProblem && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => qualityUi.navigate?.(`/holdings?instrument=${r.instrument_id}`)}
                          >
                            Enter SGB details
                          </Button>
                        )}
                        {needsCost && r.lot_event && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setCostEntryKey(open ? null : key)}
                            aria-expanded={open}
                          >
                            Enter cost &amp; date
                          </Button>
                        )}
                        {!sgbProblem && !needsCost && r.status !== "work_this_out_by_hand" && r.lot_event && (
                          <span className="text-sm text-ink-muted">Check this row</span>
                        )}
                        {!sgbProblem &&
                          !r.lot_event &&
                          r.status !== "needs_earlier_purchase" &&
                          r.status !== "work_this_out_by_hand" && (
                            <span className="text-sm text-ink-muted">
                              Enter it in Holdings
                            </span>
                          )}
                      </div>
                    )}
                  </div>
                  {r.quality_note && (
                    <p className="text-sm leading-snug text-ink">{r.quality_note}</p>
                  )}
                  {open && r.lot_event && (
                    <CostEntryForm
                      event={r.lot_event}
                      privacy={privacy}
                      busy={costEntryBusy}
                      onCancel={() => setCostEntryKey(null)}
                      onSubmit={async (payload) => {
                        setCostEntryBusy(true);
                        try {
                          await onEditEvent(r.lot_event!.id, payload);
                          setCostEntryKey(null);
                        } finally {
                          setCostEntryBusy(false);
                        }
                      }}
                    />
                  )}
                  <details className="text-sm">
                    <summary className="cursor-pointer text-accent font-semibold">
                      Rules, cost source &amp; assumptions
                    </summary>
                    <div className="mt-2 p-2.5 rounded-box border border-rule bg-surface-raised">
                      <RuleDetails
                        rules={r.rules}
                        assumptions={r.assumptions}
                        costSource={r.cost_source}
                        unsupported={r.unsupported}
                        upperLimit={r.upper_limit}
                        unsupportedNote={r.unsupported_note}
                        ruleNote={r.quality_note}
                        quality={r.quality}
                        privacy={privacy}
                      />
                    </div>
                  </details>
                </li>
              );
            })}
          </Card>
        </section>
  );
};
