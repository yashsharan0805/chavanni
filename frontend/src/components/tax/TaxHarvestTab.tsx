import { Sparkles } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { QualityBadge } from "../common/QualityBadge";
import { HarvestLeftOutCard, HarvestSuggestionCard } from "./HarvestCards";
import { qualityBrief } from "../../lib/quality";
import { formatIndianNumber, Money } from "../money/Money";
import { plainTaxNote } from "../../lib/tax";
import { Card } from "../ui";

type TaxHarvestResponse = components["schemas"]["TaxHarvestResponse"];

export const TaxHarvestTab: React.FC<{
  harvest: TaxHarvestResponse;
  privacy: boolean;
  selectedFy: string;
}> = ({ harvest, privacy, selectedFy }) => {
  const excludedCount = harvest.excluded_sales_count ?? 0;
  const excludedLabel = `${excludedCount} sale${excludedCount === 1 ? "" : "s"}`;
  const harvestLimitNum = Number(harvest.ltcg_112a_limit || 0);
  const harvestLimitLabel = `₹${formatIndianNumber(harvestLimitNum, { compact: true })}`;
  const harvestHeadroomNum = Number(harvest.ltcg_112a_headroom || 0);
  const totalHarvestGain = (harvest.gain_suggestions || []).reduce(
    (s, c) => s + Number(c.total_gain || 0),
    0
  );
  const totalHarvestLoss = (harvest.loss_suggestions || []).reduce(
    (s, c) => s + Number(c.total_gain || 0),
    0
  );
  const nothingToReview =
    !harvest.year_note &&
    harvest.gain_suggestions.length === 0 &&
    harvest.loss_suggestions.length === 0 &&
    harvest.left_out.length === 0 &&
    excludedCount === 0 &&
    Number(harvest.ltcg_112a_realized || 0) === 0 &&
    Number(harvest.stcg_realized || 0) === 0;
  return (
        <div className="space-y-4">
          {nothingToReview && (
            <Card className="p-5 sm:p-6 space-y-2">
              <h2 className="font-serif-display text-xl leading-tight text-ink">
                No holdings to review yet
              </h2>
              <p className="text-base text-ink-muted leading-relaxed max-w-2xl">
                Once you hold shares, ETFs or mutual funds, this tab will show sales to consider
                before the end of FY {selectedFy} that could lower estimated tax or use the
                tax-free long-term limit, with what each option leaves out.
              </p>
              <p className="text-base text-ink-muted leading-relaxed max-w-2xl">
                Import a statement or add a holding in Holdings to see harvesting options here.
              </p>
            </Card>
          )}
          <Card className="p-4 bg-accent-soft/35 border-accent/30 flex items-start gap-3">
            <Sparkles className="w-4 h-4 text-accent shrink-0 mt-0.5" />
            <div className="text-base text-ink leading-relaxed min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <strong>Harvesting options to discuss:</strong>
                <QualityBadge
                  quality={harvest.quality}
                  subject="Tax harvesting and tax-free room"
                />
              </div>{" "}
              {harvest.year_note ? (
                <>{harvest.year_note}</>
              ) : harvest.ltcg_112a_headroom == null ? (
                <>
                  The tax-free room left for long-term equity gains in FY {selectedFy} is unknown:{" "}
                  {excludedLabel} this year need{excludedCount === 1 ? "s" : ""} a cost, purchase
                  date or earlier purchase on record, and each may be a gain or a loss. Resolve them
                  on the Realized gains tab. Until then no gain suggestions are listed, because
                  selling could add to the tax.
                </>
              ) : harvestHeadroomNum <= 0 ? (
                <>
                  The yearly tax-free limit for long-term equity gains ({harvestLimitLabel}) in FY{" "}
                  {selectedFy} is already used by earlier gains, so selling at a gain would raise
                  the estimated tax.
                </>
              ) : (
                <>
                  At recorded prices, selling up to about{" "}
                  <strong className="text-accent">
                    <Money value={harvest.ltcg_112a_headroom} privacy={privacy} />
                  </strong>{" "}
                  of further long-term equity gains in FY {selectedFy} fits within this year's
                  tax-free limit ({harvestLimitLabel}) without raising the estimated tax.{" "}
                  {harvestHeadroomNum > harvestLimitNum
                    ? "This includes realised losses that new gains would offset first."
                    : ""}{" "}
                  Each suggestion is one option to discuss with a tax adviser, not advice.
                </>
              )}
              {harvest.ltcg_112a_headroom != null && harvest.estimate_note && (
                <p className="mt-1.5 text-warning">{plainTaxNote(harvest.estimate_note)}</p>
              )}
              {harvest.exemption_order_note && (
                <p className="mt-1.5 text-warning">
                  {plainTaxNote(harvest.exemption_order_note)}
                </p>
              )}
              {harvest.quality.state !== "exact" && (
                <p className="mt-1.5 text-warning whitespace-pre-line">
                  {qualityBrief(harvest.quality, privacy)}
                </p>
              )}
              {harvest.option_note && (
                <p className="mt-1.5 text-sm text-ink-muted">
                  {harvest.option_note}
                </p>
              )}
              {harvest.separate_lists_note && (
                <p className="mt-1.5 text-sm text-ink-muted">
                  {harvest.separate_lists_note}
                </p>
              )}
            </div>
          </Card>

          {!harvest.year_note && (
            <>
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-md font-semibold">
                    Gain suggestions to discuss ({harvest.gain_suggestions.length})
                  </h2>
                  <span className="text-sm text-ink-muted">
                    Total: <Money value={totalHarvestGain} privacy={privacy} signed />
                  </span>
                </div>
                {harvest.gain_suggestions.length === 0 ? (
                  <Card className="p-5 text-center text-base text-ink-muted whitespace-normal">
                    {harvest.ltcg_112a_headroom == null
                      ? "Tax-free room unknown until every sale has a cost, date, price or earlier purchase, so no gain suggestions are listed."
                      : harvestHeadroomNum <= 0
                      ? "No tax-free room left, so no gain suggestions are listed."
                      : "No gain options to discuss at recorded prices."}
                  </Card>
                ) : (
                  <div className="space-y-2">
                    {harvest.gain_suggestions.map((c) => (
                      <HarvestSuggestionCard
                        key={`${c.account_id}-${c.instrument_id}`}
                        c={c}
                        privacy={privacy}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-md font-semibold">
                    Loss suggestions to discuss ({harvest.loss_suggestions.length})
                  </h2>
                  <span className="text-sm text-ink-muted">
                    Total: <Money value={totalHarvestLoss} privacy={privacy} signed />
                  </span>
                </div>
                {harvest.loss_offset_note && (
                  <p className="text-sm text-warning">{harvest.loss_offset_note}</p>
                )}
                {harvest.loss_suggestions.length === 0 ? (
                  <Card className="p-5 text-center text-base text-ink-muted whitespace-normal">
                    No loss options to discuss at recorded prices.
                  </Card>
                ) : (
                  <div className="space-y-2">
                    {harvest.loss_suggestions.map((c) => (
                      <HarvestSuggestionCard
                        key={`${c.account_id}-${c.instrument_id}`}
                        c={c}
                        privacy={privacy}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <h2 className="text-md font-semibold">
                  Left out, with the reason ({harvest.left_out.length})
                </h2>
                {harvest.left_out.length === 0 ? (
                  <Card className="p-5 text-center text-base text-ink-muted whitespace-normal">
                    Every holding with units is either listed as an option or has nothing left out.
                  </Card>
                ) : (
                  <div className="space-y-2">
                    {harvest.left_out.map((e) => (
                      <HarvestLeftOutCard
                        key={`${e.account_id}-${e.instrument_id}`}
                        e={e}
                        privacy={privacy}
                      />
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
  );
};
