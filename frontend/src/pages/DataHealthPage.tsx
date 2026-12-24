import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Upload,
} from "../components/ui/icons";
import React, { useMemo, useState } from "react";
import type { components } from "../api/schema";
import { BackupHealthSection } from "../components/datahealth/BackupHealthSection";
import { Money } from "../components/money/Money";
import { Badge, Button, buttonClass, Callout, Card } from "../components/ui";
import {
  attentionCountLabel,
  completeHoldingsLabel,
  formatHealthPct,
  groupHealthItems,
  healthItemValueUnknownText,
  unpricedHoldingsLabel,
  type HealthItemLike,
} from "../lib/dataHealth";
import { apiJson } from "../lib/api";
import { makeSaveKey } from "../lib/saveKey";
import { formatDayMonth, formatIst } from "../lib/istDate";
import { maskQualityText } from "../lib/quality";
import { accountNameWithOwner } from "../lib/pan";

type DataHealthResponse = components["schemas"]["DataHealthResponse"];
type DataHealthItemDto = components["schemas"]["DataHealthItemDto"];
type DataHealthSourceDto = components["schemas"]["DataHealthSourceDto"];

export interface DataHealthPageProps {
  data: DataHealthResponse;
  privacy: boolean;
  /** Accounts from /api/meta, to show the owner's masked PAN beside an account name. */
  accounts?: Array<{ id: number; owner_pan: string | null }>;
  /** In-app navigation: keeps the person filter and privacy mode. */
  onNavigate: (path: string) => void;
  /** Reload Data Health after confirming a link. */
  onChanged?: () => Promise<void>;
}

interface IsinSuggestion {
  old_instrument_id: number;
  old_isin: string;
  new_instrument_id: number;
  new_isin: string;
  new_name: string;
  changed_on: string;
}

function isinSuggestionOf(path: string | null | undefined): IsinSuggestion | null {
  if (!path) return null;
  const q = path.includes("?") ? path.slice(path.indexOf("?") + 1) : "";
  if (!q) return null;
  const p = new URLSearchParams(q);
  const oldIsin = p.get("isin_link_old");
  const newIsin = p.get("isin_link_new");
  const oldId = Number(p.get("isin_link_old_id"));
  const newId = Number(p.get("isin_link_new_id"));
  const changedOn = p.get("isin_link_on");
  if (!oldIsin || !newIsin || !changedOn || !Number.isFinite(oldId) || !Number.isFinite(newId)) {
    return null;
  }
  return {
    old_instrument_id: oldId,
    old_isin: oldIsin,
    new_instrument_id: newId,
    new_isin: newIsin,
    new_name: p.get("isin_link_new_name") || newIsin,
    changed_on: changedOn,
  };
}

const PREVIEW_ITEMS = 3;

function maskText(text: string | null | undefined, privacy: boolean): string {
  if (!text) return "";
  return privacy ? maskQualityText(text, true) : text;
}

function fmtPeriod(start: string | null, end: string | null): string {
  if (start && end) {
    return start === end ? formatDayMonth(start) : `${formatDayMonth(start)} – ${formatDayMonth(end)}`;
  }
  if (end) return `Up to ${formatDayMonth(end)}`;
  if (start) return `From ${formatDayMonth(start)}`;
  return "Dates not stated";
}

function fmtCoverage(source: DataHealthSourceDto): string {
  const periods = source.coverage_periods ?? [];
  if (periods.length === 0) return "Dates not stated";
  return periods.map((p) => fmtPeriod(p.start ?? null, p.end ?? null)).join(", ");
}

function runStatusLabel(status: string | null | undefined): string {
  if (!status) return "Never run";
  if (status === "ok") return "Succeeded";
  if (status === "failed") return "Failed";
  if (status === "running") return "Running";
  return status;
}

function LinkButton({
  path,
  label,
  onNavigate,
}: {
  path: string;
  label: string;
  onNavigate: (path: string) => void;
}) {
  return (
    <a
      href={path}
      onClick={(e) => {
        e.preventDefault();
        onNavigate(path);
      }}
      className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline"
    >
      <span>{label}</span>
      <span aria-hidden="true">→</span>
    </a>
  );
}

const ItemRow: React.FC<{
  item: DataHealthItemDto;
  privacy: boolean;
  ownerPan?: string | null;
  onNavigate: (path: string) => void;
  onChanged?: () => Promise<void>;
}> = ({ item, privacy, ownerPan, onNavigate, onChanged }) => {
  const suggestion = isinSuggestionOf(item.link_path);
  const [confirming, setConfirming] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSaveKey, setLinkSaveKey] = useState(() => makeSaveKey());

  const confirmLink = async () => {
    if (!suggestion) return;
    setLinking(true);
    setLinkError(null);
    try {
      await apiJson("/api/corporate-actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instrument_id: suggestion.old_instrument_id,
          action_kind: "ISIN_CHANGE",
          ex_date: suggestion.changed_on,
          ratio_num: "1",
          ratio_den: "1",
          new_isin: suggestion.new_isin,
          new_instrument_id: suggestion.new_instrument_id,
          save_key: linkSaveKey,
        }),
      });
      setLinkSaveKey(makeSaveKey());
      await onChanged?.();
    } catch (err) {
      setLinkError(err instanceof Error && err.message ? err.message : "Could not link the ISINs.");
    } finally {
      setLinking(false);
    }
  };

  return (
  <li className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-md text-ink break-words">
          {item.subject}
        </span>
        {item.count > 1 && (
          <Badge>{item.count} items</Badge>
        )}
      </div>
      {item.account_label && (
        <div className="text-sm text-ink-muted break-words">
          {accountNameWithOwner(maskText(item.account_label, privacy), ownerPan)}
        </div>
      )}
      {item.detail && (
        <div className="text-sm text-ink-muted break-words leading-relaxed">
          {maskText(item.detail, privacy)}
        </div>
      )}
      {item.link_path && !suggestion && (
        <div className="pt-0.5">
          <LinkButton
            path={item.link_path}
            label={item.link_label || "Open the fix"}
            onNavigate={onNavigate}
          />
        </div>
      )}
      {suggestion && (
        <div className="pt-1 space-y-1.5">
          {!confirming ? (
            <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
              Link old ISIN to new
            </Button>
          ) : (
            <div
              role="group"
              aria-label="Confirm ISIN link"
              className="p-2.5 rounded-box border border-warning/60 bg-warning-soft space-y-1.5 text-sm"
            >
              <div className="font-semibold">Confirm link</div>
              <p className="text-ink-muted leading-snug">
                Link <span className="font-mono-code">{suggestion.old_isin}</span> to{" "}
                <span className="font-mono-code">{suggestion.new_isin}</span> ({suggestion.new_name})?
                The old and new ISIN will read as one holding; existing rows and prices stay where
                they are. The date that will be saved is{" "}
                <span className="font-mono-figure">{suggestion.changed_on}</span>. Nothing is linked
                unless you confirm.
              </p>
              {linkError && <div role="alert" className="text-error">{linkError}</div>}
              <div className="flex items-center gap-2">
                <Button variant="primary" size="sm" disabled={linking} onClick={confirmLink}>
                  {linking ? "Linking…" : "Confirm link"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={linking}
                  onClick={() => {
                    setConfirming(false);
                    setLinkError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
    <div className="shrink-0 sm:text-right text-base font-semibold whitespace-nowrap">
      {item.value !== null && item.value !== undefined ? (
        <Money value={item.value} privacy={privacy} decimals={2} />
      ) : (
        <span className="text-sm font-normal text-ink-muted">
          {healthItemValueUnknownText()}
        </span>
      )}
    </div>
  </li>
  );
};

/** Sources, feeds and backup stay visible even when there is nothing to check yet. */
const HealthFacts: React.FC<{
  data: DataHealthResponse;
  privacy: boolean;
  accounts: Array<{ id: number; owner_pan: string | null }>;
  onNavigate: (path: string) => void;
}> = ({ data, privacy, accounts, onNavigate }) => {
  const ownerByAccount = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.owner_pan])),
    [accounts]
  );
  const backupLink = data.pan_id
    ? `/settings?tab=system&pan_id=${data.pan_id}`
    : "/settings?tab=system";
  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
      {/* Statement sources */}
      <Card as="section" className="p-4 sm:p-5 space-y-3 xl:col-span-2">
        <div className="space-y-0.5">
          <h2 className="text-lg font-semibold text-ink">Statement sources</h2>
          <p className="text-sm text-ink-muted leading-relaxed">
            Last import, the dates each statement covers, gaps between covered periods and
            whether a new one is due under the limits in Settings.
          </p>
        </div>
        {(data.sources ?? []).length === 0 ? (
          <div className="rounded-box border border-rule bg-surface-sunken p-4 text-base text-ink-muted">
            No statements imported yet.
          </div>
        ) : (
          <div className="divide-y divide-rule">
            {(data.sources ?? []).map((source) => (
              <div
                key={`${source.source_kind}:${source.account_id}`}
                className="py-3.5 first:pt-0 last:pb-0 space-y-1.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-base font-semibold text-ink">
                      {source.source_label}
                    </div>
                    <div className="text-sm text-ink-muted break-words">
                      {accountNameWithOwner(
                        source.account_label,
                        ownerByAccount.get(source.account_id)
                      )}
                    </div>
                  </div>
                  {source.due ? (
                    <Badge tone="warning">
                      <AlertTriangle />
                      <span>Due now</span>
                    </Badge>
                  ) : source.limit_days !== null ? (
                    <Badge tone="gain">
                      <CheckCircle2 />
                      <span>Up to date</span>
                    </Badge>
                  ) : (
                    <Badge>No renewal limit</Badge>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-sm text-ink">
                  <div>
                    <span className="text-ink-muted">Last import: </span>
                    {source.last_import_date
                      ? formatDayMonth(source.last_import_date)
                      : "Never"}
                    {source.days_since_import !== null && (
                      <span className="text-ink-muted">
                        {" "}
                        · {source.days_since_import} day
                        {source.days_since_import === 1 ? "" : "s"} ago
                      </span>
                    )}
                    {source.limit_days !== null && (
                      <span className="text-ink-muted">
                        {" "}
                        · {source.limit_days}-day limit
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-ink-muted">Covers: </span>
                    {fmtCoverage(source)}
                  </div>
                </div>
                {(source.gaps ?? []).length > 0 && (
                  <div className="rounded-box border border-warning/50 bg-warning-soft/60 px-2.5 py-1.5 text-sm text-warning leading-relaxed">
                    <span className="font-semibold">Gap before the next statement: </span>
                    {(source.gaps ?? [])
                      .map(
                        (g) =>
                          `${fmtPeriod(g.start, g.end)} (${g.days} day${g.days === 1 ? "" : "s"})`
                      )
                      .join(", ")}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="space-y-5">
        {/* Feeds */}
        <Card as="section" className="p-4 sm:p-5 space-y-3">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold text-ink">Feeds</h2>
            <p className="text-sm text-ink-muted leading-relaxed">
              The date of the data itself, the latest run and any error.
            </p>
          </div>
          <div className="divide-y divide-rule">
            {(data.feeds ?? []).map((feed) => (
              <div key={feed.job_name} className="py-3 first:pt-0 last:pb-0 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-base font-semibold text-ink">
                    {feed.label}
                  </span>
                  {feed.stale ? (
                    <Badge tone="warning">
                      <AlertTriangle />
                      <span>{feed.data_date ? "Old" : "No data"}</span>
                    </Badge>
                  ) : (
                    <Badge tone="gain">
                      <CheckCircle2 />
                      <span>Fresh</span>
                    </Badge>
                  )}
                </div>
                <div className="text-sm text-ink">
                  <span className="text-ink-muted">Data date: </span>
                  {feed.data_date ? formatDayMonth(feed.data_date) : "No data yet"}
                  {feed.age_days !== null && (
                    <span className="text-ink-muted">
                      {" "}
                      · {feed.age_days} day{feed.age_days === 1 ? "" : "s"} old ·{" "}
                      {feed.limit_days}-day limit
                    </span>
                  )}
                </div>
                <div className="text-sm text-ink">
                  <span className="text-ink-muted">Last run: </span>
                  <span
                    className={
                      feed.last_run_status === "failed"
                        ? "font-semibold text-error"
                        : ""
                    }
                  >
                    {runStatusLabel(feed.last_run_status)}
                  </span>
                  {feed.last_run_at && (
                    <span className="text-ink-muted"> · {formatIst(feed.last_run_at)}</span>
                  )}
                </div>
                {feed.last_error && (
                  <div className="rounded-box border border-error/50 bg-error-soft px-2.5 py-1.5 text-sm text-error break-words leading-relaxed">
                    {maskText(feed.last_error, privacy)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>

        {/* Backup */}
        <BackupHealthSection
          backup={data.backup}
          privacy={privacy}
          backupLink={backupLink}
          onNavigate={onNavigate}
          maskText={maskText}
          runStatusLabel={runStatusLabel}
          LinkButton={LinkButton}
        />
      </div>
    </div>
  );
};

export const DataHealthPage: React.FC<DataHealthPageProps> = ({
  data,
  privacy,
  accounts = [],
  onNavigate,
  onChanged,
}) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => groupHealthItems(data.items as HealthItemLike[]), [data.items]);
  const ownerByAccount = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.owner_pan])),
    [accounts]
  );
  const typedGroups = useMemo(
    () =>
      groups.map((g) => ({
        ...g,
        items: g.items as DataHealthItemDto[],
      })),
    [groups]
  );

  if (data.empty) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Quality
          </h1>
          <p className="text-base text-ink-muted">
            What can be trusted, and what to fix first.
          </p>
        </div>
        <Card className="p-6 sm:p-8 space-y-3 max-w-3xl">
          <div>
            <Badge tone="accent" caps>
              {data.scope}
            </Badge>
          </div>
          <h2 className="font-serif-display text-2xl leading-tight text-ink">
            Nothing to check yet
          </h2>
          <p className="text-base text-ink-muted leading-relaxed max-w-xl">
            No holdings or sales in this scope yet. Import a statement or add a holding, then
            this page shows what can be trusted and what to fix first.
          </p>
          <div className="pt-1">
            <a
              href="/inbox?tab=upload"
              onClick={(e) => {
                e.preventDefault();
                onNavigate("/inbox?tab=upload");
              }}
              className={buttonClass("primary", "md")}
            >
              <Upload />
              <span>Import statements</span>
            </a>
          </div>
        </Card>
        {typedGroups.length > 0 && (
          <section className="space-y-3" aria-label="What to fix first">
            <h2 className="text-md font-semibold text-ink">What to fix first</h2>
            <div className="space-y-3">
              {typedGroups.map((group) => (
                <Card key={group.key} className="overflow-hidden">
                  <div className="p-4 border-b border-rule bg-surface-sunken/60 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-ink">
                        {group.label}
                      </h3>
                      <Badge>
                        {group.items.length} item{group.items.length === 1 ? "" : "s"}
                      </Badge>
                    </div>
                    <p className="text-sm text-ink-muted leading-relaxed max-w-3xl">
                      {maskText(group.explanation, privacy)}
                    </p>
                  </div>
                  <ul className="divide-y divide-rule">
                    {group.items.map((item) => (
                      <ItemRow
                        key={item.key}
                        item={item}
                        privacy={privacy}
                        onNavigate={onNavigate}
                        onChanged={onChanged}
                      />
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          </section>
        )}
        <HealthFacts
          data={data}
          privacy={privacy}
          accounts={accounts}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  const pct = formatHealthPct(data.summary.complete_pct);
  const checked = data.summary.checked;
  const sWord = (n: number) => (n === 1 ? "" : "s");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl sm:text-2xl font-semibold tracking-tight text-ink">
            Quality
          </h1>
          <p className="text-base text-ink-muted">
            What can be trusted, and what to fix first.
          </p>
        </div>
        <Badge variant="outline">
          <span>{data.scope}</span>
          <span>·</span>
          <span>as of {formatDayMonth(data.as_of)}</span>
        </Badge>
      </div>

      {/* Summary */}
      <Card as="section" className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2 min-w-0">
            {pct ? (
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-3xl sm:text-3xl font-semibold tracking-tight leading-none text-ink">
                  {pct}
                </span>
                <span className="text-lg sm:text-lg font-serif-lead text-ink-muted">
                  of your net worth has complete data
                </span>
              </div>
            ) : (
              <div className="font-serif-lead text-xl sm:text-xl text-ink">
                No priced holdings yet — there is no completeness percentage.
              </div>
            )}
            <p className="text-base text-ink-muted">
              {unpricedHoldingsLabel(data.summary.unpriced_count)}
            </p>
            {data.summary.priced_value !== null && data.summary.complete_value !== null && (
              <p className="text-base text-ink-muted">
                Complete value <Money value={data.summary.complete_value} privacy={privacy} /> of{" "}
                <Money value={data.summary.priced_value} privacy={privacy} /> across{" "}
                {data.summary.priced_holdings_count} priced holding
                {sWord(data.summary.priced_holdings_count)}.{" "}
                {completeHoldingsLabel(
                  data.summary.complete_holdings_count,
                  data.summary.priced_holdings_count
                )}
              </p>
            )}
          </div>
          {data.summary.attention_count > 0 ? (
            <Badge tone="warning">
              <AlertTriangle />
              <span>{attentionCountLabel(data.summary.attention_count)}</span>
            </Badge>
          ) : (
            <Badge tone="gain">
              <CheckCircle2 />
              <span>Everything checked is in order</span>
            </Badge>
          )}
        </div>

        {data.summary.all_clear && (
          <Callout tone="success" title="Everything checked is fine.">
            Checked {checked.holdings} holding{sWord(checked.holdings)} against prices, costs,
            purchase dates, tax readings and returns, {checked.reconcile_rows} statement balance
            {sWord(checked.reconcile_rows)}, {checked.sources} statement source
            {sWord(checked.sources)}, {checked.feeds} feed{sWord(checked.feeds)} and the last
            backup — no problems found.
          </Callout>
        )}

        {data.summary.all_clear && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <ShieldCheck className="w-3.5 h-3.5 text-gain" />
            <span>
              Nothing needs attention. Keep importing statements and syncing feeds as they fall
              due.
            </span>
          </div>
        )}
      </Card>

      {/* To-do list */}
      {typedGroups.length > 0 && (
        <section className="space-y-3" aria-label="What to fix first">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-ink">What to fix first</h2>
            <span className="text-sm text-ink-muted">
              Ordered by affected value; unknown values last
            </span>
          </div>
          <div className="space-y-3">
            {typedGroups.map((group) => {
              const isOpen = !!expanded[group.key];
              const long = group.items.length > PREVIEW_ITEMS;
              const visible = long && !isOpen ? group.items.slice(0, PREVIEW_ITEMS) : group.items;
              const hiddenCount = group.items.length - visible.length;
              return (
                <Card key={group.key} className="overflow-hidden">
                  <div className="p-4 border-b border-rule bg-surface-sunken/60 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-md font-semibold text-ink">
                          {group.label}
                        </h3>
                        <Badge>
                          {group.items.length} item{group.items.length === 1 ? "" : "s"}
                        </Badge>
                      </div>
                      <p className="text-sm text-ink-muted leading-relaxed max-w-3xl">
                        {maskText(group.explanation, privacy)}
                      </p>
                    </div>
                  </div>
                  <ul className="divide-y divide-rule">
                    {visible.map((item) => (
                      <ItemRow
                        key={item.key}
                        item={item}
                        privacy={privacy}
                        ownerPan={
                          item.account_id != null
                            ? ownerByAccount.get(item.account_id)
                            : undefined
                        }
                        onNavigate={onNavigate}
                        onChanged={onChanged}
                      />
                    ))}
                  </ul>
                  {long && (
                    <div className="p-2.5 sm:px-4 border-t border-rule">
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() =>
                          setExpanded((cur) => ({ ...cur, [group.key]: !cur[group.key] }))
                        }
                        aria-expanded={isOpen}
                        icon={isOpen ? <ChevronUp /> : <ChevronDown />}
                      >
                        {isOpen ? (
                          <span>Show fewer</span>
                        ) : (
                          <span>
                            Show {hiddenCount} more {group.label.toLowerCase()}
                          </span>
                        )}
                      </Button>
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </section>
      )}

      <HealthFacts
        data={data}
        privacy={privacy}
        accounts={accounts}
        onNavigate={onNavigate}
      />
    </div>
  );
};
