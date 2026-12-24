import React from "react";
import type { components } from "../../api/schema";
import { Money } from "../money/Money";
import { hidesEventUnitsAndPrice, showsEventAmount } from "../../lib/holdingsPanel";
import type { OverviewNavigate } from "../../lib/overview";
import { Badge, Button, Card, type Tone } from "../ui";

/** The same colours the ledger has always used for event types: buys gain, sells loss, income gold. */
/** "SWITCH_IN" as a person would write it. A theme that sets labels in capitals does so itself. */
function eventTypeLabel(eventType: string): string {
  const words = eventType.replace(/_/g, " ").toLowerCase().replace(/\b(sgb|rsu|nps)\b/g, (w) => w.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function eventTypeTone(eventType: string): Tone {
  const t = eventType.toUpperCase();
  if (t === "BUY" || t === "SWITCH_IN" || t === "OPENING_LOT" || t === "SGB_ISSUE" || t === "RSU_VEST") return "gain";
  if (t === "SELL" || t === "SWITCH_OUT" || t === "REDEMPTION") return "loss";
  if (t === "DIVIDEND" || t === "DIVIDEND_REINVEST" || t === "INTEREST") return "highlight";
  return "neutral";
}

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewRecentActivity: React.FC<{
  data: OverviewResponse;
  privacy: boolean;
  onNavigate: OverviewNavigate;
}> = ({ data, privacy, onNavigate }) => (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold tracking-tight">Recent activity</h2>
              <Button variant="link" size="sm" onClick={() => onNavigate("holdings")}>
                Open full ledger →
              </Button>
            </div>
            <Card className="overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Instrument</th>
                    <th>Account</th>
                    <th className="num">Units</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_events.map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => onNavigate("holdings", { instrumentId: ev.instrument_id })}
                      className="cursor-pointer"
                    >
                      <td className="font-mono-figure text-sm whitespace-nowrap">
                        {ev.trade_date}
                      </td>
                      <td>
                        <Badge tone={eventTypeTone(ev.event_type)} mono caps>
                          {eventTypeLabel(ev.event_type)}
                        </Badge>
                      </td>
                      <td className="font-semibold max-w-[240px] truncate">{ev.instrument_name}</td>
                      <td className="text-ink-muted text-sm whitespace-nowrap">
                        {ev.account_label}
                      </td>
                      <td className="num">
                        <span className="inline-flex flex-col items-end">
                          <span>
                            {hidesEventUnitsAndPrice(ev) ? "—" : Number(ev.quantity).toFixed(3)}
                          </span>
                          {ev.statement_note && (
                            <span className="text-2xs text-ink-muted text-right max-w-[180px] whitespace-normal leading-tight">
                              {ev.statement_note}
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="num">
                        {showsEventAmount(ev) ? (
                          <Money value={ev.amount} privacy={privacy} />
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </section>
  );
