import React, { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { InfoTip } from "../common/InfoTip";
import { Money } from "../money/Money";
import { Button, Callout, Field, Select } from "../ui";

type Classification = components["schemas"]["InstrumentClassificationResponse"];
type Preview = components["schemas"]["ClassPreviewResponse"];
type Choice = components["schemas"]["TaxClassChoiceRequest"];
type PanDto = components["schemas"]["PanDto"];

export const CLASS_LABELS: Record<string, string> = {
  equity_oriented: "Equity-oriented fund",
  specified_mf: "Specified fund (s.50AA / s.76)",
  other: "Other fund",
};

const CLASS_HELP: Record<string, string> = {
  equity_oriented:
    "At least 65% in domestic listed equity shares (or a qualifying equity ETF fund of funds). Long-term gains get the s.112A/s.198 rate and exemption; short-term gains the s.111A/s.196 rate.",
  specified_mf:
    "A 'specified' fund under s.50AA/s.76: from 1 Apr 2025, more than 65% in debt and money-market instruments (or 65% or more in units of such funds). Before 1 Apr 2025 the old test was not more than 35% in domestic equity shares. Units bought on or after 1 Apr 2023 are always short-term at slab rate.",
  other:
    "Neither equity-oriented nor specified: long-term gains are taxed under s.112 (12.5% from 23 Jul 2024), short-term gains at slab rate.",
};

const SOURCE_LABELS: Record<string, string> = {
  user: "set by you",
  amfi: "from the AMFI category",
  guess: "guessed — not verified",
  kind: "from what it is",
};

interface TaxClassPanelProps {
  instrumentId: number;
  privacy: boolean;
  pans?: PanDto[];
  /** Opaque pan_id of the selected person, for a PAN-scoped preview. */
  selectedPan?: string;
  /** Called after a choice is saved or removed, so every page reloads its figures. */
  onChanged: () => Promise<void>;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

/** The fund's tax class: who decided it, your own choice, and a preview of what a choice would change. */
export const TaxClassPanel: React.FC<TaxClassPanelProps> = ({
  instrumentId,
  privacy,
  pans,
  selectedPan,
  onChanged,
}) => {
  const [info, setInfo] = useState<Classification | null>(null);
  const [draft, setDraft] = useState<Choice | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewMode, setPreviewMode] = useState<"choice" | "back" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiJson<Classification>(`/api/instruments/${instrumentId}/classification`);
      setInfo(res);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load the tax class.");
    }
  }, [instrumentId]);

  useEffect(() => {
    setInfo(null);
    setDraft(null);
    setPreview(null);
    setPreviewMode(null);
    void load();
  }, [load]);

  const url = `/api/instruments/${instrumentId}/classification`;

  const showPreview = async (choice: Choice | null, mode: "choice" | "back" = "choice") => {
    setBusy(true);
    setErr(null);
    try {
      const previewUrl = selectedPan
        ? `${url}/preview?pan_id=${encodeURIComponent(selectedPan)}`
        : `${url}/preview`;
      setPreview(
        await apiJson<Preview>(previewUrl, {
          method: "POST",
          headers: JSON_HEADERS,
          body: choice ? JSON.stringify(choice) : undefined,
        })
      );
      setPreviewMode(mode);
    } catch (e) {
      setPreview(null);
      setPreviewMode(null);
      setErr(e instanceof Error ? e.message : "Could not preview.");
    } finally {
      setBusy(false);
    }
  };

  const change = (next: Choice) => {
    setDraft(next);
    void showPreview(next, "choice");
  };

  const focusSummary = () => {
    window.requestAnimationFrame(() => summaryRef.current?.focus());
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setErr(null);
    try {
      setInfo(await apiJson<Classification>(url, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(draft) }));
      setDraft(null);
      setPreview(null);
      setPreviewMode(null);
      await onChanged();
      focusSummary();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const backToAutomatic = async () => {
    setBusy(true);
    setErr(null);
    try {
      setInfo(await apiJson<Classification>(url, { method: "DELETE" }));
      setDraft(null);
      setPreview(null);
      setPreviewMode(null);
      await onChanged();
      focusSummary();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not go back to automatic.");
    } finally {
      setBusy(false);
    }
  };

  if (!info) return err ? <Callout tone="error">{err}</Callout> : null;
  if (!info.can_override) return null;

  const guessed =
    info.effective_sources.before_fy2025_26 === "guess" ||
    info.effective_sources.from_fy2025_26 === "guess";
  const shown = draft ?? info.effective;
  const panLabel = (panId: string) => {
    const p = pans?.find((x) => x.pan_id === panId);
    return p ? p.label : "";
  };

  const select = (field: keyof Choice, label: string) => (
    <Field label={label}>
      <Select
        label={label}
        value={shown[field]}
        disabled={busy}
        onValueChange={(v) => change({ ...shown, [field]: v })}
        options={info.classes.map((c) => ({ value: c, label: CLASS_LABELS[c] ?? c }))}
      />
    </Field>
  );

  return (
    <section
      aria-label="Tax class"
      className={`p-2.5 rounded-box border text-sm space-y-2 ${
        guessed
          ? "border-warning/50 bg-warning-soft"
          : "border-rule bg-surface"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-semibold">Tax class</div>
        <div className={guessed ? "font-semibold text-warning" : "text-ink-muted"}>
          {info.effective_sources.before_fy2025_26 === info.effective_sources.from_fy2025_26
            ? SOURCE_LABELS[info.effective_sources.before_fy2025_26] ??
              info.effective_sources.before_fy2025_26
            : `before 1 Apr 2025: ${
                SOURCE_LABELS[info.effective_sources.before_fy2025_26] ??
                info.effective_sources.before_fy2025_26
              }; from then: ${
                SOURCE_LABELS[info.effective_sources.from_fy2025_26] ??
                info.effective_sources.from_fy2025_26
              }`}
        </div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-ink-muted">Sold before 1 Apr 2025</dt>
        <dd className="inline-flex items-center gap-1">
          {CLASS_LABELS[info.effective.before_fy2025_26] ?? info.effective.before_fy2025_26}
          <InfoTip
            label={CLASS_LABELS[info.effective.before_fy2025_26] ?? info.effective.before_fy2025_26}
            explanation={CLASS_HELP[info.effective.before_fy2025_26]}
          />
        </dd>
        <dt className="text-ink-muted">Sold from 1 Apr 2025</dt>
        <dd className="inline-flex items-center gap-1">
          {CLASS_LABELS[info.effective.from_fy2025_26] ?? info.effective.from_fy2025_26}
          <InfoTip
            label={CLASS_LABELS[info.effective.from_fy2025_26] ?? info.effective.from_fy2025_26}
            explanation={CLASS_HELP[info.effective.from_fy2025_26]}
          />
        </dd>
      </dl>
      <p className="text-ink-muted leading-snug">
        The rules split at 1 Apr 2025: before then a fund was &quot;specified&quot; if not more than 35%
        was in domestic equity shares; from then on only a fund with more than 65% in debt and
        money-market instruments is specified.
      </p>
      {info.user_override && (
        <p className="leading-snug">
          Your choice is used instead of the automatic class (
          {CLASS_LABELS[info.automatic.before_fy2025_26]} / {CLASS_LABELS[info.automatic.from_fy2025_26]}).
        </p>
      )}
      <p className="text-ink-muted leading-snug">
        {info.user_override ? `Automatic class reason: ${info.automatic_note}` : info.automatic_note}
      </p>

      <details>
        <summary
          ref={summaryRef}
          tabIndex={0}
          className="cursor-pointer font-semibold text-accent py-1.5 min-h-[32px] inline-flex items-center"
        >
          {info.user_override ? "Change your choice" : "Set the class yourself"}
        </summary>
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {select("before_fy2025_26", "Sold before 1 Apr 2025")}
            {select("from_fy2025_26", "Sold from 1 Apr 2025")}
          </div>
          {preview && (
            <div role="status" className="space-y-1.5">
              {preview.sales.length === 0 ? (
                <p className="text-ink-muted">
                  {previewMode === "back"
                    ? "No sale changes going back to automatic"
                    : "No sale of this fund changes"}
                  {preview.unchanged_sales > 0 ? ` (${preview.unchanged_sales} checked)` : ""}.
                </p>
              ) : (
                <>
                  <p className="font-semibold">
                    {previewMode === "back"
                      ? preview.sales.length === 1
                        ? "Going back to automatic: 1 sale changes:"
                        : `Going back to automatic: ${preview.sales.length} sales change:`
                      : preview.sales.length === 1
                        ? "1 sale changes:"
                        : `${preview.sales.length} sales change:`}
                  </p>
                  <ul className="space-y-0.5">
                    {preview.years.map((y) => (
                      <li key={`${y.pan_id}-${y.fy}`}>
                        FY {y.fy}
                        {panLabel(y.pan_id) ? ` · ${panLabel(y.pan_id)}` : ""}: estimated tax{" "}
                        <Money value={y.estimated_tax_before} privacy={privacy} decimals={2} /> →{" "}
                        <Money value={y.estimated_tax_after} privacy={privacy} decimals={2} />; slab-rate gain{" "}
                        <Money value={y.slab_gain_before} privacy={privacy} decimals={2} /> →{" "}
                        <Money value={y.slab_gain_after} privacy={privacy} decimals={2} />
                      </li>
                    ))}
                  </ul>
                  <ul className="space-y-0.5 text-sm text-ink-muted">
                    {preview.sales.map((s) => (
                      <li key={`${s.sell_event_id}-${s.lot_id}`}>
                        {!selectedPan && panLabel(s.pan_id) ? `${panLabel(s.pan_id)} · ` : ""}
                        <span className="font-mono-figure">{s.sell_date}</span> · gain{" "}
                        <Money value={s.gain} privacy={privacy} decimals={2} />
                        {s.after_gain !== s.gain && (
                          <>
                            {" "}
                            → <Money value={s.after_gain} privacy={privacy} decimals={2} />
                          </>
                        )}{" "}
                        · {s.before_term} {s.before_section}
                        {s.before_tax_rate_pct ? ` ${s.before_tax_rate_pct}%` : " slab"} → {s.after_term}{" "}
                        {s.after_section}
                        {s.after_tax_rate_pct ? ` ${s.after_tax_rate_pct}%` : " slab"}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-ink-muted">
                    The estimate leaves out slab-rate gains (your slab is not known) and is not tax advice.
                  </p>
                </>
              )}
              {preview.other_changed_sales > 0 && (
                <p className="text-sm font-semibold text-warning">
                  Saving also changes{" "}
                  {preview.other_changed_sales === 1
                    ? "1 sale"
                    : `${preview.other_changed_sales} sales`}{" "}
                  of other family members. The class belongs to the fund, not one person.
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || !draft} onClick={() => void save()}>
              Save my choice
            </Button>
            {info.user_override && (
              <Button disabled={busy} onClick={() => void backToAutomatic()}>
                Back to automatic
              </Button>
            )}
            {info.user_override && (
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  void showPreview(null, "back");
                }}
              >
                Preview going back
              </Button>
            )}
          </div>
        </div>
      </details>
      {err && (
        <Callout tone="error">{err}</Callout>
      )}
    </section>
  );
};
