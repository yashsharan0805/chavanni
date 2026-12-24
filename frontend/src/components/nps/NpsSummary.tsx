import { Lock } from "../ui/icons";
import React from "react";
import { accountNameWithOwner } from "../../lib/pan";
import { showsEventAmount } from "../../lib/holdingsPanel";
import { Money, ReturnBadge } from "../money/Money";
import { Badge, Switch } from "../ui";
import type { NpsAccount, NpsEvent, NpsHolding } from "./npsShared";

export interface NpsSummaryProps {
  accounts: NpsAccount[];
  holdings: NpsHolding[];
  events: NpsEvent[];
  privacy: boolean;
  taxNote: string;
  feedEnabled: boolean;
  feedBusy: boolean;
  onToggleFeed: (next: boolean) => Promise<void>;
}

export const NpsSummary: React.FC<NpsSummaryProps> = ({
  accounts,
  holdings,
  events,
  privacy,
  taxNote,
  feedEnabled,
  feedBusy,
  onToggleFeed,
}) => (
  <>
    <p className="text-sm text-ink-muted leading-snug mt-0.5">
      {taxNote}. Tier I is locked.
    </p>

    <div className="rounded-box border border-rule bg-surface-sunken p-2.5 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Switch
          checked={feedEnabled}
          disabled={feedBusy}
          aria-label="Download NPS NAVs automatically"
          label="Download NPS NAVs automatically"
          onCheckedChange={(next) => void onToggleFeed(next)}
        />
      </div>
      <p className="text-xs text-ink-muted leading-snug">
        When on, Chavanni downloads the daily public NPS NAV ZIP from Protean eGov at{" "}
        <span className="font-mono-code">npscra.proteantech.in</span> (the same file for everyone;
        no holdings or personal details are sent).{" "}
        <a
          href="https://www.npscra.proteantech.in/terms-of-use.php"
          target="_blank"
          rel="noreferrer"
          className="text-accent underline"
        >
          Terms of use
        </a>
      </p>
    </div>

    {accounts.length > 0 && (
      <div className="flex flex-wrap gap-2 text-sm">
        {accounts.map((a) => (
          <span
            key={a.id}
            className="inline-flex max-w-full flex-wrap items-center gap-1.5 px-2 py-1 rounded-box border border-rule bg-surface-sunken whitespace-nowrap"
          >
            <span className="font-semibold whitespace-nowrap">
              {accountNameWithOwner(a.label, a.owner_pan)}
            </span>
            {a.locked && (
              <Badge variant="outline">
                <Lock aria-hidden /> Locked
              </Badge>
            )}
          </span>
        ))}
      </div>
    )}

    {holdings.length > 0 && (
      <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
        <table className="cv-ledger-table cv-ledger-table-compact text-sm w-full sm:min-w-[780px] [&_th]:px-1 [&_td]:px-1 sm:[&_th]:px-2 sm:[&_td]:px-2">
          <thead>
            <tr>
              <th>Scheme</th>
              <th className="hidden sm:table-cell">Tier</th>
              <th className="num">Units</th>
              <th className="num hidden sm:table-cell">Cost</th>
              <th className="num hidden sm:table-cell">NAV</th>
              <th className="num">Value</th>
              <th className="num hidden sm:table-cell">Gain</th>
              <th className="num hidden sm:table-cell">XIRR</th>
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => (
              <tr key={h.instrument_id}>
                <td className="min-w-0 sm:min-w-[180px]">
                  <div className="font-semibold text-sm sm:text-sm break-words">
                    {h.name}
                  </div>
                  <div className="font-mono-figure text-xs text-ink-muted break-words">
                    <span className="font-mono-code">{h.nps_details?.scheme_code || h.ticker || "—"}</span> ·{" "}
                    {h.nps_details?.pension_fund_manager || h.amc || "—"}
                    {h.nps_details?.asset_class ? ` · Scheme ${h.nps_details.asset_class}` : ""}
                  </div>
                  {h.nps_details?.tax_note && (
                    <div className="text-xs text-warning">
                      {h.nps_details.tax_note}
                    </div>
                  )}
                  <div className="sm:hidden mt-1 space-y-0.5 text-xs text-ink-muted">
                    <div className="whitespace-nowrap">
                      <span className="font-semibold text-ink">
                        Tier {h.nps_details?.tier || "—"}
                      </span>
                      {h.nps_details?.locked && (
                        <Badge variant="outline" className="ml-1">
                          <Lock aria-hidden /> Locked
                        </Badge>
                      )}
                    </div>
                    <div>
                      Cost{" "}
                      <Money value={h.cost_basis} privacy={privacy} decimals={2} />
                      {" · "}NAV{" "}
                      <Money value={h.latest_price} privacy={privacy} decimals={4} />
                    </div>
                    <div>
                      XIRR{" "}
                      <ReturnBadge
                        kind="XIRR"
                        ratePct={h.xirr_pct}
                        annualised={h.xirr_annualised}
                        leftOutNote={h.xirr_note}
                        compact
                      />
                      {h.xirr_pct === null && h.xirr_note && (
                        <span className="text-warning"> · {h.xirr_note}</span>
                      )}
                    </div>
                  </div>
                </td>
                <td className="hidden sm:table-cell whitespace-nowrap">
                  <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap">
                    <span className="whitespace-nowrap">Tier {h.nps_details?.tier || "—"}</span>
                    {h.nps_details?.locked && (
                      <Badge variant="outline">
                        <Lock aria-hidden /> Locked
                      </Badge>
                    )}
                  </span>
                </td>
                <td className="num whitespace-nowrap">{Number(h.units).toFixed(3)}</td>
                <td className="num whitespace-nowrap hidden sm:table-cell">
                  <Money value={h.cost_basis} privacy={privacy} decimals={2} />
                </td>
                <td className="num whitespace-nowrap hidden sm:table-cell">
                  <Money value={h.latest_price} privacy={privacy} decimals={4} />
                  {h.price_date && (
                    <div className="text-2xs text-ink-muted">{h.price_date}</div>
                  )}
                </td>
                <td className="num font-semibold whitespace-nowrap">
                  <Money value={h.market_value} privacy={privacy} decimals={2} />
                  <div className="sm:hidden mt-0.5 text-xs font-normal">
                    <span className="text-ink-muted">Gain </span>
                    <Money
                      value={h.unrealized_gain}
                      privacy={privacy}
                      signed
                      showArrow
                      decimals={2}
                    />
                  </div>
                </td>
                <td className="num whitespace-nowrap hidden sm:table-cell">
                  <Money
                    value={h.unrealized_gain}
                    privacy={privacy}
                    signed
                    showArrow
                    pct={h.unrealized_gain_pct}
                    decimals={2}
                  />
                </td>
                <td className="num whitespace-nowrap hidden sm:table-cell">
                  <ReturnBadge
                    kind="XIRR"
                    ratePct={h.xirr_pct}
                    annualised={h.xirr_annualised}
                    leftOutNote={h.xirr_note}
                    compact
                  />
                  {h.xirr_pct === null && h.xirr_note && (
                    <div className="text-2xs text-warning whitespace-normal max-w-[170px] leading-tight text-right ml-auto">
                      {h.xirr_note}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}

    {events.length > 0 && (
      <div className="text-sm text-ink-muted">
        <span className="font-semibold text-ink">Recent NPS activity: </span>
        {events.slice(0, 5).map((ev) => (
          <span key={ev.id} className="inline-block mr-3">
            {ev.trade_date} · {ev.event_type} · {ev.instrument_name} ·{" "}
            {Number(ev.quantity).toLocaleString("en-IN", { maximumFractionDigits: 3 })} units ·{" "}
            {showsEventAmount(ev) ? (
              <Money value={ev.amount} privacy={privacy} decimals={2} />
            ) : (
              <span>—</span>
            )}
            {ev.voluntary_amount ? (
              <>
                {" "}
                · voluntary <Money value={ev.voluntary_amount} privacy={privacy} decimals={2} />
              </>
            ) : (
              ""
            )}
            {ev.nps_scheme_change ? " · scheme change" : ""}
            {ev.nps_charge ? " · charge (units cancelled)" : ""}
          </span>
        ))}
      </div>
    )}
  </>
);
