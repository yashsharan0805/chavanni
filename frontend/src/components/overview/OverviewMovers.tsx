import { ShieldCheck, TrendingDown, TrendingUp } from "../ui/icons";
import React, { useMemo } from "react";
import type { components } from "../../api/schema";
import { Money } from "../money/Money";
import type { OverviewNavigate } from "../../lib/overview";
import { Button, Card } from "../ui";

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewMovers: React.FC<{
  data: OverviewResponse;
  privacy: boolean;
  onNavigate: OverviewNavigate;
}> = ({ data, privacy, onNavigate }) => {
  const topGainers = useMemo(() => data.top_gainers || [], [data.top_gainers]);
  const topLosers = useMemo(() => data.top_losers || [], [data.top_losers]);
  return (
    <>
          {(topGainers.length > 0 || topLosers.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Card className="p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-gain" />
                    <span>Top Gainers</span>
                  </h3>
                  <Button variant="link" size="sm" onClick={() => onNavigate("holdings")}>
                    All holdings →
                  </Button>
                </div>
                {topGainers.length === 0 ? (
                  <p className="text-sm text-ink-muted py-2">
                    No priced holdings with gains yet.
                  </p>
                ) : (
                  <div className="divide-y divide-rule">
                    {topGainers.map((h) => (
                      <button
                        key={h.instrument_id}
                        type="button"
                        onClick={() => onNavigate("holdings", { instrumentId: h.instrument_id })}
                        className="w-full py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-hover rounded-item px-1.5 -mx-1.5 motion-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-base font-semibold truncate">{h.name}</div>
                          <div className="text-xs text-ink-muted">
                            <Money value={h.market_value} privacy={privacy} /> · {h.weight_pct}%
                          </div>
                        </div>
                        <div className="text-right shrink-0 text-sm font-semibold">
                          <Money
                            value={h.unrealized_gain}
                            privacy={privacy}
                            signed
                            showArrow
                            pct={h.unrealized_gain_pct}
                          />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </Card>

              {topLosers.length > 0 ? (
                <Card className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold flex items-center gap-1.5">
                      <TrendingDown className="w-4 h-4 text-loss" />
                      <span>Losers / Laggards</span>
                    </h3>
                    <Button variant="link" size="sm" onClick={() => onNavigate("tax")}>
                      Tax harvesting →
                    </Button>
                  </div>
                  <div className="divide-y divide-rule">
                    {topLosers.map((h) => (
                      <button
                        key={h.instrument_id}
                        type="button"
                        onClick={() => onNavigate("holdings", { instrumentId: h.instrument_id })}
                        className="w-full py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-hover rounded-item px-1.5 -mx-1.5 motion-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-base font-semibold truncate">{h.name}</div>
                          <div className="text-xs text-ink-muted">
                            <Money value={h.market_value} privacy={privacy} /> · {h.weight_pct}%
                          </div>
                        </div>
                        <div className="text-right shrink-0 text-sm font-semibold">
                          <Money
                            value={h.unrealized_gain}
                            privacy={privacy}
                            signed
                            showArrow
                            pct={h.unrealized_gain_pct}
                          />
                        </div>
                      </button>
                    ))}
                  </div>
                </Card>
              ) : (
                <Card className="p-4 flex flex-col justify-between space-y-3 bg-gain-soft/35">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-base font-semibold text-gain">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Portfolio Health · All holdings in profit</span>
                    </div>
                    <p className="text-sm text-ink-muted leading-relaxed">
                      {data.cost_unknown_count > 0 || data.unpriced_count > 0
                        ? `Every priced position with a known cost in ${data.scope_label} currently trades above its FIFO cost basis. Holdings with unknown cost or no price are not included.`
                        : `Every priced position in ${data.scope_label} currently trades above its FIFO cost basis.`}{" "}
                      Check LTCG exemption harvesting headroom or inspect look-through overlap.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => onNavigate("tax")}>
                      Tax harvesting →
                    </Button>
                    <Button size="sm" onClick={() => onNavigate("overlap")}>
                      Overlap &amp; risk →
                    </Button>
                  </div>
                </Card>
              )}
            </div>
          )}
    </>
  );
};
