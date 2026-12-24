import type { components } from "../../api/schema";
import { QualityBadge } from "../common/QualityBadge";
import { Money } from "../money/Money";
import { Badge, Card } from "../ui";
import { EvidenceBadge, RuleDetails } from "./RuleDetails";
import { rowEvidence, unitsLabel } from "../../lib/tax";
import { maskInrText } from "../../lib/privacy";

type HarvestSuggestionDto = components["schemas"]["HarvestSuggestionDto"];
type HarvestLeftOutDto = components["schemas"]["HarvestLeftOutDto"];


export function HarvestSuggestionCard({
  c,
  privacy,
}: {
  c: HarvestSuggestionDto;
  privacy: boolean;
}) {
  return (
    <Card className="p-3 sm:p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold break-words">{c.instrument_name}</div>
          <div className="text-xs text-ink-muted break-words">
            {c.account_label} · sale {c.sale_date}
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs label-case tracking-wider text-ink-muted">
            Total result
          </div>
          <div className="text-lg font-semibold">
            <Money value={c.total_gain} privacy={privacy} signed showArrow />
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
        <div>
          <div className="text-xs text-ink-muted">Sell (oldest units first)</div>
          <div className="font-normal">{unitsLabel(c.units)}</div>
          <div className="text-xs text-ink-muted">
            at <Money value={c.price} privacy={privacy} decimals={2} />
            {c.price_date !== c.sale_date ? ` (price ${c.price_date})` : ""}
          </div>
        </div>
        <div>
          <div className="text-xs text-ink-muted">Short term</div>
          <Money value={c.short_term_gain} privacy={privacy} signed showArrow />
        </div>
        <div>
          <div className="text-xs text-ink-muted">Long term</div>
          <Money value={c.long_term_gain} privacy={privacy} signed showArrow />
        </div>
      </div>
      {Number(c.bonus_stripping_adjustment || 0) > 0 && (
        <div className="text-sm text-ink-muted">
          Includes <Money value={c.bonus_stripping_adjustment} privacy={privacy} decimals={2} />{" "}
          tax cost added by the bonus-stripping rule (already in the gains above).
        </div>
      )}
      {(c.section_labels ?? []).length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-ink-muted">Sections:</span>
          {(c.section_labels ?? []).map((label) => (
            <Badge key={label} variant="outline" mono>
              {label}
            </Badge>
          ))}
          <EvidenceBadge evidence={rowEvidence(c.rule_evidence)} unsupported={false} />
        </div>
      )}
      <div>
        <QualityBadge
          quality={c.quality}
          subject={`Harvest suggestion ${c.instrument_name}`}
          compact
        />
      </div>
      {((c.rules ?? []).length > 0 || (c.assumptions ?? []).length > 0) && (
        <details className="text-sm">
          <summary className="cursor-pointer text-accent font-semibold">
            Rules, sections &amp; assumptions
          </summary>
          <div className="mt-2 p-2.5 rounded-box border border-rule bg-surface-raised">
            <RuleDetails
              rules={c.rules}
              assumptions={c.assumptions}
              quality={c.quality}
              privacy={privacy}
            />
          </div>
        </details>
      )}
      {c.warnings.length > 0 && (
        <ul className="space-y-1 text-sm leading-snug text-warning">
          {c.warnings.map((w) => (
            <li key={w.code}>{w.message}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function HarvestLeftOutCard({ e, privacy }: { e: HarvestLeftOutDto; privacy: boolean }) {
  const hasLocks = e.locked_units && Number(e.locked_units) > 0;
  return (
    <Card className="p-3 sm:p-4 space-y-1.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold break-words">{e.instrument_name}</div>
          <div className="text-xs text-ink-muted break-words">
            {e.account_label}
          </div>
        </div>
        <div className="text-right text-sm whitespace-nowrap">
          {unitsLabel(e.units)}
        </div>
      </div>
      {hasLocks && (
        <div className="text-sm text-ink-muted">
          Locked ELSS: {unitsLabel(e.locked_units || "0")}
          {e.unlocks_on && e.unlocks_last_on && e.unlocks_on !== e.unlocks_last_on
            ? ` · unlock from ${e.unlocks_on} to ${e.unlocks_last_on}`
            : e.unlocks_on
            ? ` · unlock on ${e.unlocks_on}`
            : ""}
        </div>
      )}
      <ul className="space-y-1 text-sm leading-snug">
        {e.reasons.map((r) => (
          <li key={`${r.code}-${r.message}`}>{privacy ? maskInrText(r.message) : r.message}</li>
        ))}
      </ul>
    </Card>
  );
}
