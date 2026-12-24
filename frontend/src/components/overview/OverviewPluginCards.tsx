import { AlertTriangle, Clock, Info, Puzzle } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import type { OverviewNavigate } from "../../lib/overview";
import { Badge, Button, Card } from "../ui";
import type { Tone } from "../ui";

type OverviewPluginCardDto = components["schemas"]["OverviewPluginCardDto"];
type PluginCardContentDto = components["schemas"]["PluginCardContentDto"];

const TONE_BADGE: Record<string, Tone> = {
  positive: "gain",
  warning: "warning",
  danger: "error",
  info: "accent",
  neutral: "neutral",
};

const TONE_BAR: Record<string, string> = {
  positive: "bg-gain",
  warning: "bg-warning",
  danger: "bg-error",
  info: "bg-accent",
  neutral: "bg-ink-muted",
};

const TONE_TEXT: Record<string, string> = {
  positive: "text-gain",
  warning: "text-warning",
  danger: "text-error",
  info: "text-accent",
  neutral: "text-ink",
};

function formatGeneratedAt(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function clampPct(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function formatDeltaLabel(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return `${raw} pp`;
  if (n > 0) return `+${raw} pp`;
  return `${raw} pp`;
}

export interface PluginCardViewProps {
  card: PluginCardContentDto;
  privacy: boolean;
  pluginName?: string;
  pluginSource?: "bundled" | "unverified";
  generatedAt?: string;
  staleRefresh?: boolean;
  staleError?: string | null;
  onOpenExtensions?: () => void;
}

export const PluginCardView: React.FC<PluginCardViewProps> = ({
  card,
  privacy,
  pluginName,
  pluginSource,
  generatedAt,
  staleRefresh = false,
  staleError = null,
  onOpenExtensions,
}) => {
  // Privacy Mode treats ALL plugin-generated values as sensitive so unverified plugins cannot
  // bypass masking by omitting sensitivity flags. For unverified plugins, collapse the entire
  // card body behind a placeholder showing only the plugin name and Unverified badge.
  const maskVal = (text: string): string => (privacy ? "•••••" : text);

  if (privacy && pluginSource === "unverified") {
    return (
      <Card as="article"
        className="p-5 space-y-2"
        data-testid={`plugin-card-${card.key}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Puzzle
              className="w-4 h-4 text-accent shrink-0"
              aria-hidden="true"
            />
            <h3 className="text-md font-semibold text-ink">
              {pluginName ?? "Unverified plugin"}
            </h3>
            <Badge tone="warning">
              Unverified
            </Badge>
          </div>
          {onOpenExtensions && (
            <Button
              variant="link"
              size="sm"
              onClick={onOpenExtensions}
            >
              {pluginName ? `${pluginName} · Plugin` : "Extensions"}
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-muted">
          Unverified plugin content hidden in privacy mode.
        </p>
      </Card>
    );
  }

  return (
    <Card as="article"
      className="p-5 space-y-4"
      data-testid={`plugin-card-${card.key}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Puzzle
              className="w-4 h-4 text-accent shrink-0"
              aria-hidden="true"
            />
            <h3 className="text-md font-semibold text-ink">
              {card.title}
            </h3>
            {card.badge && (
              <Badge tone={privacy ? TONE_BADGE.neutral : (TONE_BADGE[card.badge.tone] ?? TONE_BADGE.neutral)}>
                {maskVal(card.badge.label)}
              </Badge>
            )}
            {pluginSource === "unverified" && (
              <Badge tone="warning">
                Unverified
              </Badge>
            )}
          </div>
          {card.subtitle && (
            <p className="text-sm text-ink-muted">
              {privacy ? "Portfolio figures hidden in privacy mode" : card.subtitle}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          {staleRefresh && (
            <Badge tone="warning" title={staleError || "Last refresh failed; showing previous result."}>
              <AlertTriangle aria-hidden="true" />
              <span>Stale (last refresh failed)</span>
            </Badge>
          )}
          {generatedAt && (
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3 h-3" aria-hidden="true" />
              <span>Updated {formatGeneratedAt(generatedAt)}</span>
            </span>
          )}
          {onOpenExtensions && (
            <Button
              variant="link"
              size="sm"
              onClick={onOpenExtensions}
            >
              {pluginName ? `${pluginName} · Plugin` : "Extensions"}
            </Button>
          )}
        </div>
      </div>

      {card.disclaimer && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-box border border-warning/50 bg-warning-soft text-sm text-ink leading-relaxed">
          <AlertTriangle
            className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <span>{card.disclaimer}</span>
        </div>
      )}

      {card.metrics && card.metrics.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {card.metrics.map((m, idx) => (
            <div
              key={`${m.label}-${idx}`}
              className="p-3 rounded-box border border-rule bg-surface space-y-0.5"
            >
              <div className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                {m.label}
              </div>
              <div
                className={`text-lg font-semibold tabular-nums ${
                  TONE_TEXT[m.tone ?? "neutral"] ?? TONE_TEXT.neutral
                }`}
              >
                {maskVal(m.value)}
              </div>
              {m.subtext && (
                <div className="text-xs text-ink-muted">
                  {privacy ? "•••••" : m.subtext}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {card.bars && card.bars.length > 0 && (
        <div className="space-y-3">
          {card.bars.map((bar, idx) => {
            const cur = clampPct(bar.current_pct);
            const tgt = bar.target_pct != null ? clampPct(bar.target_pct) : null;
            return (
              <div key={`${bar.label}-${idx}`} className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">
                      {bar.label}
                    </span>
                    {bar.value_display && (
                      <span className="text-sm text-ink-muted tabular-nums">
                        {maskVal(bar.value_display)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="font-semibold text-ink">
                      {maskVal(`${bar.current_pct}%`)}
                    </span>
                    {bar.target_pct != null && (
                      <span className="text-xs text-ink-muted">
                        target {maskVal(`${bar.target_pct}%`)}
                      </span>
                    )}
                    {bar.delta_pct != null && (
                      <Badge tone={TONE_BADGE[bar.tone ?? "neutral"] ?? TONE_BADGE.neutral}>
                        {maskVal(formatDeltaLabel(bar.delta_pct))}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="relative h-2.5 rounded-box bg-surface-sunken overflow-hidden">
                  <div
                    className={`h-full rounded-box ${
                      TONE_BAR[bar.tone ?? "info"] ?? TONE_BAR.info
                    }`}
                    style={{ width: privacy ? "0%" : `${cur}%` }}
                  />
                  {tgt !== null && !privacy && (
                    <div
                      aria-hidden="true"
                      className="absolute top-0 bottom-0 w-0.5 bg-ink"
                      style={{ left: `${tgt}%` }}
                      title={`Target ${bar.target_pct}%`}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {card.table && card.table.rows.length > 0 && (
        <div className="overflow-x-auto border border-rule rounded-box">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-rule bg-surface-sunken/60">
                {card.table.columns.map((col, ci) => (
                  <th
                    key={`${col}-${ci}`}
                    className="px-3 py-1.5 font-semibold text-xs text-ink-muted"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {card.table.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="px-3 py-1.5 text-ink tabular-nums"
                    >
                      {maskVal(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {card.callouts && card.callouts.length > 0 && (
        <div className="space-y-2">
          {card.callouts.map((c, idx) => (
            <div
              key={`${c.title}-${idx}`}
              className={`flex items-start gap-2 p-3 rounded-box border text-sm leading-relaxed ${
                c.tone === "warning"
                  ? "border-warning/50 bg-warning-soft text-ink"
                  : "border-rule bg-surface text-ink-muted"
              }`}
            >
              {c.tone === "warning" ? (
                <AlertTriangle
                  className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              ) : (
                <Info
                  className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold text-ink">
                  {privacy ? "Details hidden in privacy mode" : c.title}
                </div>
                <div>
                  {privacy ? "•••••" : c.body}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {card.footer && (
        <p className="text-xs text-ink-muted border-t border-rule pt-2.5">
          {privacy ? "•••••" : card.footer}
        </p>
      )}
    </Card>
  );
};

export interface OverviewPluginCardsProps {
  cards: OverviewPluginCardDto[];
  privacy: boolean;
  onNavigate: OverviewNavigate;
}

export const OverviewPluginCards: React.FC<OverviewPluginCardsProps> = ({
  cards,
  privacy,
  onNavigate,
}) => {
  if (!cards || cards.length === 0) return null;

  return (
    <section
      className="space-y-4"
      aria-label="Plugin cards"
      data-testid="overview-plugin-cards"
    >
      {cards.map((item) => (
        <PluginCardView
          key={`${item.plugin_id}:${item.card_key}`}
          card={item.card}
          privacy={privacy}
          pluginName={item.plugin_name}
          pluginSource={item.plugin_source}
          generatedAt={item.generated_at}
          staleRefresh={item.stale_refresh}
          staleError={item.stale_error}
          onOpenExtensions={() => onNavigate("settings", { settingsTab: "extensions" })}
        />
      ))}
    </section>
  );
};
