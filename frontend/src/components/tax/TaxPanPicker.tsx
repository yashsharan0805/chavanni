import { ArrowRight, Users } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { InfoTip } from "../common/InfoTip";
import { Badge, Card } from "../ui";
import { maskPan, maskPanText } from "../../lib/pan";

type PanDto = components["schemas"]["PanDto"];
type TaxLabelsResponse = components["schemas"]["TaxLabelsResponse"];

export const TaxPanPicker: React.FC<{
  pans: PanDto[];
  selectedFy: string;
  taxLabels: TaxLabelsResponse | null;
  onSelectPan: (panId: string) => void;
}> = ({ pans, selectedFy, taxLabels, onSelectPan }) => (
    <Card className="p-6 max-w-2xl space-y-4">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-box bg-accent-soft text-accent flex items-center justify-center shrink-0">
          <Users className="w-4 h-4" />
        </div>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold flex items-center gap-1.5">
            <span>Select a Family Member (PAN)</span>
            <InfoTip term="SEC_112A" explanation={taxLabels?.ltcg_112a_note} />
          </h2>
          <p className="text-base text-ink-muted leading-relaxed">
            Exemptions (including the {taxLabels?.ltcg_112a_exemption_label ?? "LTCG"} allowance)
            apply per PAN. Choose a person for FY {selectedFy || "this year"}.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        {pans.map((p) => (
          <button
            key={p.pan_id}
            type="button"
            onClick={() => onSelectPan(p.pan_id)}
            className="p-3.5 rounded-box border border-rule-strong bg-surface hover:border-accent hover:bg-accent-soft/30 text-left motion-colors group"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-md text-ink">
                {maskPanText(p.label)}
              </span>
              {p.is_primary && (
                <Badge tone="accent">Primary</Badge>
              )}
            </div>
            <div
              className="font-mono-code text-sm text-ink-muted mt-1"
              aria-label="PAN hidden"
            >
              {maskPan(p.pan)}
            </div>
            <div className="mt-2.5 text-sm font-semibold text-accent inline-flex items-center gap-1">
              <span>View FY {selectedFy} tax worksheet</span>
              <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 motion-slide" />
            </div>
          </button>
        ))}
      </div>
    </Card>
  );
