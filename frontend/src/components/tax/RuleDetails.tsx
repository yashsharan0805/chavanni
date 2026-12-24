import { ChevronDown, ChevronRight } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { qualityExplanation } from "../../lib/quality";
import { costSourceLabel, evidenceLabel, lowerOrUpper } from "../../lib/tax";
import { Badge } from "../ui";

type TaxRuleDto = components["schemas"]["TaxRuleDto"];
type QualityDto = components["schemas"]["QualityDto"];

export const SaleExpandContext = React.createContext<{
  expandedKey: string | null;
  toggle: (key: string) => void;
}>({ expandedKey: null, toggle: () => {} });

/** How far a tax reading is backed by the rules: not verified or unsupported (warning), supported (gold), else neutral. */
export const EvidenceBadge: React.FC<{
  evidence: string | null | undefined;
  unsupported?: boolean | null;
  label?: string | null;
}> = ({ evidence, unsupported, label }) => (
  <Badge
    tone={
      unsupported || !evidence || evidence === "unverified"
        ? "warning"
        : evidence === "supported"
        ? "highlight"
        : "neutral"
    }
  >
    {label || evidenceLabel(evidence, unsupported ?? undefined)}
  </Badge>
);

export const SaleExpandButton: React.FC<{
  rowKey: string;
  instrumentName: string;
  sellDate: string;
}> = ({ rowKey, instrumentName, sellDate }) => {
  const { expandedKey, toggle } = React.useContext(SaleExpandContext);
  const open = expandedKey === rowKey;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={`sale-details-${rowKey}`}
      aria-label={`${open ? "Hide" : "Show"} rules, cost source and assumptions for ${instrumentName} sold ${sellDate}`}
      onClick={() => toggle(rowKey)}
      className="p-0.5 rounded-item border border-transparent hover:border-accent text-ink-muted hover:text-accent"
    >
      {open ? (
        <ChevronDown className="w-3.5 h-3.5" aria-hidden />
      ) : (
        <ChevronRight className="w-3.5 h-3.5" aria-hidden />
      )}
    </button>
  );
};

export const RuleDetails: React.FC<{
  rules?: TaxRuleDto[];
  assumptions?: string[];
  ruleVersion?: string | null;
  costSource?: string | null;
  unsupported?: boolean;
  upperLimit?: boolean;
  unsupportedNote?: string | null;
  ruleNote?: string | null;
  quality?: QualityDto | null;
  privacy: boolean;
}> = ({
  rules,
  assumptions,
  ruleVersion,
  costSource,
  unsupported,
  upperLimit,
  unsupportedNote,
  ruleNote,
  quality,
  privacy,
}) => {
  const list = rules ?? [];
  const items = assumptions ?? [];
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {ruleVersion && (
          <span className="text-ink-muted">
            Rule version: <span className="font-mono-code">{ruleVersion}</span>
          </span>
        )}
        {costSource && (
          <span className="text-ink-muted">
            Cost source: <strong className="text-ink">{costSourceLabel(costSource)}</strong>
          </span>
        )}
      </div>
      {unsupported && (
        <div className="p-2.5 rounded-box border border-warning/60 bg-warning-soft text-ink">
          <strong>Unsupported{lowerOrUpper(upperLimit)}:</strong>{" "}
          {unsupportedNote || "The app does not compute this rule."}
        </div>
      )}
      {ruleNote && (
        <p className="text-ink">
          <strong>Reading:</strong> {ruleNote}
        </p>
      )}
      {quality && quality.state !== "exact" && (
        <div className="whitespace-pre-line text-ink-muted">
          <strong className="text-ink">Data quality:</strong> {qualityExplanation(quality, privacy)}
        </div>
      )}
      {list.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs label-case tracking-wider font-semibold text-ink-muted">
            Rules behind this figure
          </div>
          <ul className="space-y-2">
            {list.map((rule) => (
              <li key={rule.id} className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  {rule.section_label && (
                    <Badge variant="outline" mono>
                      {rule.section_label}
                    </Badge>
                  )}
                  <EvidenceBadge
                    evidence={rule.evidence}
                    unsupported={rule.unsupported}
                    label={rule.evidence_label}
                  />
                  {rule.rate && (
                    <span className="text-xs text-ink-muted">{rule.rate}</span>
                  )}
                </div>
                <p className="text-ink">{rule.sentence}</p>
                <a
                  href={`https://github.com/shantanugoel/chavanni/blob/main/${rule.anchor}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-accent underline break-all"
                >
                  {rule.anchor}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {items.length > 0 && (
        <div>
          <div className="text-xs label-case tracking-wider font-semibold text-ink-muted">
            Assumptions
          </div>
          <ul className="list-disc pl-4 space-y-0.5 text-ink">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
