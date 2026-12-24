import React from "react";
import type { components } from "../../api/schema";
import {
  hasQualityBadge,
  qualityBadgeAriaLabel,
  qualityExplanation,
  type QualityLike,
} from "../../lib/quality";
import { InfoTip } from "./InfoTip";

type QualityDto = components["schemas"]["QualityDto"];

/**
 * The one shared data-quality badge (issue #17). State, labels, explanation, affected counts and
 * the fix link all come from the API, which reads them from core/ledger/quality.py. Exact figures
 * show no badge. Works by hover, keyboard focus and touch through InfoTip's accessible popover.
 * Privacy mode hides every amount in the explanation, including for screen readers.
 */
export interface QualityUiValue {
  privacy?: boolean;
  navigate?: (path: string) => void;
  /** True when a link cannot be handled on this screen/panel (hide it rather than reload). */
  hideLink?: (quality: QualityLike) => boolean;
  /** Handle a fix link in place (for example open the cost form in a holding panel). */
  fix?: (quality: QualityLike, path: string) => boolean;
}

export const QualityUiContext = React.createContext<QualityUiValue>({});

export interface QualityBadgeProps {
  quality: QualityDto | null | undefined;
  compact?: boolean;
  /** Which figure this badge is for; used in the accessible name. */
  subject?: string;
}

function badgeTone(state: string): string {
  if (state === "estimated") {
    return "text-highlight decoration-highlight";
  }
  return "text-accent decoration-accent";
}

export const QualityBadge: React.FC<QualityBadgeProps> = ({
  quality,
  compact = false,
  subject = "data quality",
}) => {
  const ui = React.useContext(QualityUiContext);
  if (!quality || !hasQualityBadge(quality)) return null;
  const hidden = ui.hideLink ? ui.hideLink(quality) : false;
  const linkPath = hidden ? null : quality.link_path;
  const handleNavigate = (path: string) => {
    if (ui.fix && ui.fix(quality, path)) return;
    ui.navigate?.(path);
  };
  return (
    <span className="inline-flex align-middle max-w-full">
      <InfoTip
        label={quality.label}
        ariaLabel={qualityBadgeAriaLabel(subject, quality)}
        explanation={qualityExplanation(quality, !!ui.privacy)}
        linkPath={linkPath}
        linkLabel={hidden ? null : quality.link_label}
        onNavigate={linkPath && (ui.navigate || ui.fix) ? handleNavigate : undefined}
      >
        <span
          className={`cv-quality-badge-label ${compact ? "text-2xs" : "text-2xs"} font-label font-semibold label-case tracking-wider underline decoration-dotted underline-offset-2 ${badgeTone(
            quality.state
          )}`}
        >
          {quality.label}
        </span>
      </InfoTip>
    </span>
  );
};
