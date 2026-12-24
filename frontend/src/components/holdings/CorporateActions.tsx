import { Pencil, Plus, Trash2 } from "../ui/icons";
import React, { useEffect, useId, useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import {
  actionKindWord,
  corporateActionBody,
  corporateActionUpdateBody,
  EARLIEST_ACTION_DATE,
  emptyCorporateActionForm,
  formatUnits,
  formFromBonusCreditPrefill,
  formFromSaved,
  isEditableActionKind,
  maxAllotmentDate,
  readyForPreview,
  unitWord,
  type BonusCreditPrefill,
  type CorporateActionFormValues,
  type CorporateActionKind,
} from "../../lib/corporateAction";
import { formatDayMonth, formatIstDate, todayIst } from "../../lib/istDate";
import { makeSaveKey } from "../../lib/saveKey";
import { Money } from "../money/Money";
import { Button, Callout, Checkbox, Field, IconButton, Input, NativeSelect } from "../ui";

type CorporateActionDto = components["schemas"]["CorporateActionDto"];
type PreviewResponse = components["schemas"]["CorporateActionPreviewResponse"];

const JSON_HEADERS = { "Content-Type": "application/json" };

const KIND_OPTIONS: Array<{ value: CorporateActionKind; label: string }> = [
  { value: "BONUS", label: "Bonus" },
  { value: "SPLIT", label: "Split or consolidation" },
  { value: "DEMERGER", label: "Demerger" },
  { value: "MERGER", label: "Merger (shares only)" },
  { value: "ISIN_CHANGE", label: "ISIN change" },
];

interface CorporateActionsProps {
  instrumentId: number;
  /** The saved, live actions of this holding (from the holding detail). */
  actions: CorporateActionDto[];
  canAdd: boolean;
  /** True for shares/ETFs (whole units, called shares); false for mutual fund units. */
  wholeUnits: boolean;
  /** The backend's max days after today for a bonus's allotment date. */
  allotmentLeadDays: number;
  /** Opaque PAN id of the scope bar, or undefined for the whole family. */
  selectedPan?: string;
  privacy: boolean;
  /** Statement bonus credits with no saved bonus action (#125). */
  bonusCreditPrefills?: BonusCreditPrefill[];
  /** Shared notes where the saved bonus and statement credits differ by 1 unit or more. */
  bonusCreditNotes?: string[];
  /** When set, open the bonus form prefilled from the credit with this date. */
  openBonusCreditDate?: string | null;
  onOpenedBonusCredit?: () => void;
  /** Reload holdings after a change. */
  onChanged: () => Promise<void>;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

const UnitsChange: React.FC<{ before: string; after: string }> = ({ before, after }) => (
  <span className="inline-flex flex-wrap items-center justify-end gap-x-1 font-mono-figure">
    <span>{formatUnits(before)}</span>
    <span aria-label="becomes">→</span>
    <strong>{formatUnits(after)}</strong>
  </span>
);

const CostChange: React.FC<{
  before: string | null;
  after: string | null;
  privacy: boolean;
  beforeUnits?: string;
  afterUnits?: string;
  wholeUnits?: boolean;
}> = ({ before, after, privacy, beforeUnits, afterUnits, wholeUnits = true }) => {
  const empty = wholeUnits ? "no shares" : "no units";
  const unknown = (
    <span className="text-ink-muted" title="At least one lot has no known cost">
      cost unknown
    </span>
  );
  const showBefore =
    before === null && beforeUnits === "0" ? (
      <span className="text-ink-muted">{empty}</span>
    ) : before === null ? (
      unknown
    ) : (
      <Money value={before} privacy={privacy} decimals={2} />
    );
  const showAfter =
    after === null && afterUnits === "0" ? (
      <span className="text-ink-muted">{empty}</span>
    ) : after === null ? (
      unknown
    ) : (
      <span className="font-semibold"><Money value={after} privacy={privacy} decimals={2} /></span>
    );
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-1">
      {showBefore}
      <span aria-label="becomes">→</span>
      {showAfter}
    </span>
  );
};

/** What the action does to each account, worked out by the same code that saving uses. */
export const PreviewTable: React.FC<{
  preview: PreviewResponse;
  privacy: boolean;
  heading: string;
  wholeUnits?: boolean;
  actionKind?: string;
}> = ({ preview, privacy, heading, wholeUnits = true, actionKind }) => (
  <div className="space-y-2" aria-live="polite">
    <div className="text-xs label-case tracking-wider font-semibold text-ink-muted">{heading}</div>
    {preview.accounts.length > 0 && (
      <div className="text-base">
        Units held: <UnitsChange before={preview.units_before} after={preview.units_after} />
        {preview.multiple !== null && preview.units_before !== preview.units_after && (
          <span className="text-ink-muted"> ({preview.multiple}×)</span>
        )}
      </div>
    )}
    {preview.warnings.map((w) => (
      <div key={w} role="note">
        <Callout tone="warning">{w}</Callout>
      </div>
    ))}
    {(preview.companies ?? []).length > 0 && (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
        {(preview.companies ?? []).map((c) => (
          <div
            key={`${c.role}-${c.name}`}
            className="p-2 rounded-box border border-rule bg-surface-sunken space-y-1"
          >
            <div className="font-semibold">
              {actionKind === "ISIN_CHANGE"
                ? c.role === "old"
                  ? "Old ISIN"
                  : "New ISIN"
                : c.role === "old"
                  ? "Old company"
                  : "New company"}
            </div>
            <div className="text-ink-muted break-words">
              {c.name}
              {c.isin && <> (<span className="font-mono-code">{c.isin}</span>)</>}
            </div>
            <div>
              Units: <UnitsChange before={c.units_before} after={c.units_after} />
            </div>
            <div>
              Average cost:{" "}
              <CostChange
                before={c.avg_cost_before ?? null}
                after={c.avg_cost_after ?? null}
                privacy={privacy}
                beforeUnits={c.units_before}
                afterUnits={c.units_after}
              />
            </div>
          </div>
        ))}
      </div>
    )}
    {preview.accounts.length > 0 && (
      <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
        <table className="cv-ledger-table cv-ledger-table-compact">
          <thead>
            <tr>
              <th>Account</th>
              <th className="num">Units</th>
              <th className="num">Average cost</th>
            </tr>
          </thead>
          <tbody>
            {preview.accounts.map((a) => (
              <React.Fragment key={a.account_label}>
                <tr>
                  <td className="whitespace-normal break-all">{a.account_label}</td>
                  <td className="num">
                    <UnitsChange before={a.units_before} after={a.units_after} />
                  </td>
                  <td className="num">
                    <CostChange
                      before={a.avg_cost_before}
                      after={a.avg_cost_after}
                      privacy={privacy}
                      beforeUnits={a.units_before}
                      afterUnits={a.units_after}
                      wholeUnits={wholeUnits}
                    />
                  </td>
                </tr>
                {a.fraction_note && (
                  <tr>
                    <td colSpan={3} className="whitespace-normal text-sm text-ink-muted">
                      {formatUnits(a.bonus_credited ?? "")} new{" "}
                      {unitWord(a.bonus_credited ?? "", wholeUnits)} credited. {a.fraction_note}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    )}
    {preview.date_used_note && (
      <p className="text-sm text-ink-muted leading-snug">{preview.date_used_note}</p>
    )}
    {preview.record_date_note && (
      <p className="text-sm text-ink-muted leading-snug">{preview.record_date_note}</p>
    )}
  </div>
);

interface FormProps {
  instrumentId: number;
  editing: CorporateActionDto | null;
  prefill?: BonusCreditPrefill | null;
  selectedPan?: string;
  privacy: boolean;
  wholeUnits: boolean;
  allotmentLeadDays: number;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}

const ActionForm: React.FC<FormProps> = ({
  instrumentId,
  editing,
  prefill,
  selectedPan,
  privacy,
  wholeUnits,
  allotmentLeadDays,
  onSaved,
  onCancel,
}) => {
  const today = todayIst();
  const maxAllotment = maxAllotmentDate(today, allotmentLeadDays);
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  const [form, setForm] = useState<CorporateActionFormValues>(() =>
    editing
      ? formFromSaved(editing)
      : prefill
      ? formFromBonusCreditPrefill(prefill)
      : emptyCorporateActionForm(today)
  );
  const requireRecordDate = prefill !== null && form.kind === "BONUS";
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const uid = useId();

  const bonus = form.kind === "BONUS";
  const isinChange = form.kind === "ISIN_CHANGE";
  const shareAction = form.kind === "MERGER" || form.kind === "DEMERGER";
  const ratio = Number(form.received) / Number(form.held);
  // A bonus of 2 new for 1 held triples the holding: ask for a tick before it can be saved.
  const needsTick = bonus && Number.isFinite(ratio) && ratio >= 2;

  const set = (patch: Partial<CorporateActionFormValues>) => {
    setConfirmed(false);
    setSaveError(null);
    setForm((f) => ({ ...f, ...patch }));
  };

  useEffect(() => {
    if (!readyForPreview(form, requireRecordDate)) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const ac = new AbortController();
    setPreviewing(true);
    const timer = window.setTimeout(async () => {
      const qs = selectedPan ? `?pan_id=${encodeURIComponent(selectedPan)}` : "";
      try {
        const res = await apiJson<PreviewResponse>(`/api/corporate-actions/preview${qs}`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({
            ...corporateActionBody(form, editing?.instrument_id ?? instrumentId),
            replaces_id: editing?.id ?? null,
          }),
          signal: ac.signal,
        });
        setPreview(res);
        setPreviewError(null);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setPreview(null);
        setPreviewError(errorText(err, "Could not work out the effect."));
      } finally {
        if (!ac.signal.aborted) setPreviewing(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [form, instrumentId, editing?.id, editing?.instrument_id, selectedPan, requireRecordDate]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      if (editing) {
        await apiJson(`/api/corporate-actions/${editing.id}`, {
          method: "PUT",
          headers: JSON_HEADERS,
          body: JSON.stringify({ ...corporateActionUpdateBody(form), save_key: saveKey }),
        });
      } else {
        await apiJson("/api/corporate-actions", {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({ ...corporateActionBody(form, instrumentId), save_key: saveKey }),
        });
      }
      setSaveKey(makeSaveKey());
      await onSaved();
    } catch (err) {
      setSaveError(errorText(err, "Failed to save corporate action"));
    } finally {
      setSaving(false);
    }
  };

  const canSave = preview !== null && !previewing && !saving && (!needsTick || confirmed);

  return (
    <form
      onSubmit={save}
      aria-label={editing ? "Edit corporate action" : "Add corporate action"}
      className="p-3 rounded-box border border-rule-strong bg-surface space-y-3 text-base"
    >
      <div className="font-semibold text-base">{editing ? "Edit corporate action" : "Add a corporate action"}</div>
      {saveError && <Callout tone="error">{saveError}</Callout>}
      <Field label="What happened" className="max-w-xs">
        <NativeSelect
          size="sm"
          value={form.kind}
          disabled={editing !== null}
          onChange={(e) => {
            const kind = e.target.value as CorporateActionKind;
            const received =
              kind === "SPLIT" ? "5" : kind === "ISIN_CHANGE" ? "1" : "1";
            set({ kind, received, held: "1" });
          }}
        >
          {KIND_OPTIONS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </NativeSelect>
      </Field>

      {bonus ? (
        <fieldset className="space-y-1">
          <legend className="sr-only">Bonus ratio</legend>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-base">
            <span>You received</span>
            <span className="w-16 shrink-0">
              <Input
                size="sm"
                mono
                id={`${uid}-received`}
                aria-label={wholeUnits ? "New shares received" : "New units received"}
                type="text"
                inputMode="decimal"
                value={form.received}
                onChange={(e) => set({ received: e.target.value })}
                className="text-center"
              />
            </span>
            <span>new {unitWord(form.received, wholeUnits)} for every</span>
            <span className="w-16 shrink-0">
              <Input
                size="sm"
                mono
                id={`${uid}-held`}
                aria-label={wholeUnits ? "Shares held for each bonus" : "Units held for each bonus"}
                type="text"
                inputMode="decimal"
                value={form.held}
                onChange={(e) => set({ held: e.target.value })}
                className="text-center"
              />
            </span>
            <span>held</span>
          </div>
          <p className="text-sm text-ink-muted">
            A 1-for-1 bonus doubles your holding: 100 {wholeUnits ? "shares become 200" : "units become 200"}.
          </p>
        </fieldset>
      ) : isinChange ? (
        <fieldset className="space-y-1">
          <legend className="sr-only">ISIN change</legend>
          <Field label="New ISIN">
            <Input
              size="sm"
              aria-label="New ISIN"
              type="text"
              value={form.newIsin ?? ""}
              onChange={(e) => set({ newIsin: e.target.value.toUpperCase() })}
              placeholder="INE040A01034"
            />
          </Field>
          <p className="text-sm text-ink-muted leading-snug">
            The old and new ISIN read as one holding, with the same history, prices and lots. If the
            new ISIN already exists as its own instrument, the two are joined; existing rows stay
            where they were recorded, and deleting this action separates them again.
          </p>
        </fieldset>
      ) : (
        <fieldset className="space-y-1">
          <legend className="sr-only">Ratio</legend>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-base">
            <span>Each</span>
            <span className="w-16 shrink-0">
              <Input
                size="sm"
                mono
                id={`${uid}-held`}
                aria-label={wholeUnits ? "Old shares" : "Old units"}
                type="text"
                inputMode="decimal"
                value={form.held}
                onChange={(e) => set({ held: e.target.value })}
                className="text-center"
              />
            </span>
            <span>old {unitWord(form.held, wholeUnits)} {form.kind === "DEMERGER" ? "received" : "became"}</span>
            <span className="w-16 shrink-0">
              <Input
                size="sm"
                mono
                id={`${uid}-received`}
                aria-label={wholeUnits ? "New shares" : "New units"}
                type="text"
                inputMode="decimal"
                value={form.received}
                onChange={(e) => set({ received: e.target.value })}
                className="text-center"
              />
            </span>
            <span>new {unitWord(form.received, wholeUnits)}</span>
          </div>
          <p className="text-sm text-ink-muted">
            {form.kind === "SPLIT"
              ? `A 10 to 1 face-value split: each 1 old ${wholeUnits ? "share" : "unit"} became 10 new ${wholeUnits ? "shares" : "units"}.`
              : form.kind === "MERGER"
                ? "Merger paid only in shares of an Indian company: each old share becomes the given number of new-company shares. Total cost and original dates stay with the lots."
                : "Demerger: the new company gets the stated share of cost and new shares; the old shares keep the rest. Without the new company the new holding is missing."}
          </p>
        </fieldset>
      )}

      {shareAction && (
        <fieldset className="space-y-2">
          <legend className="sr-only">New company</legend>
          <div className={`grid gap-2 grid-cols-1 ${form.kind === "DEMERGER" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
            <Field label={<>New company ISIN{form.kind === "MERGER" ? "" : " (optional)"}</>}>
              <Input
                size="sm"
                aria-label="New company ISIN"
                type="text"
                value={form.newIsin ?? ""}
                onChange={(e) => set({ newIsin: e.target.value.toUpperCase() })}
                placeholder="INE..."
              />
            </Field>
            <Field label="New company name (optional)">
              <Input
                size="sm"
                aria-label="New company name"
                type="text"
                value={form.newName ?? ""}
                onChange={(e) => set({ newName: e.target.value })}
                placeholder="New Company Ltd"
              />
            </Field>
            {form.kind === "DEMERGER" && (
              <Field
                label="Share of cost to new company (%)"
                description={
                  <>
                    Where to find it: the share of cost stated in the company&apos;s notice to shareholders about the demerger.
                  </>
                }
              >
                <Input
                  size="sm"
                  aria-label="Share of cost to new company"
                  type="text"
                  inputMode="decimal"
                  value={form.costPct ?? ""}
                  onChange={(e) => set({ costPct: e.target.value })}
                  placeholder="25"
                />
              </Field>
            )}
          </div>
          {form.kind === "MERGER" && (
            <Checkbox
              checked
              onCheckedChange={() => {}}
              label="Paid only in shares. Cash or other consideration is refused."
            />
          )}
        </fieldset>
      )}

      <div className={`grid gap-2 grid-cols-1 ${bonus ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <Field label={<>Ex-date{requireRecordDate ? " (required)" : ""}</>}>
          <Input
            size="sm"
            type="date"
            value={form.exDate}
            required={requireRecordDate}
            min={EARLIEST_ACTION_DATE}
            max={today}
            onChange={(e) => set({ exDate: e.target.value })}
          />
        </Field>
        {bonus && (
          <Field label={requireRecordDate ? "Record date (required)" : "Record date (optional)"}>
            <Input
              size="sm"
              type="date"
              value={form.recordDate}
              required={requireRecordDate}
              min={EARLIEST_ACTION_DATE}
              max={maxAllotment}
              onChange={(e) => set({ recordDate: e.target.value })}
            />
          </Field>
        )}
        {bonus && (
          <Field label="Allotment date (optional)">
            <Input
              size="sm"
              type="date"
              value={form.allotmentDate}
              min={form.exDate || EARLIEST_ACTION_DATE}
              max={maxAllotment}
              onChange={(e) => set({ allotmentDate: e.target.value })}
            />
          </Field>
        )}
      </div>
      {bonus && (
        <p className="text-sm text-ink-muted leading-snug">
          The new shares count from the allotment date, which starts their holding period. Without it the
          ex-date is used. Whole shares are credited; a fraction is left out. Bonus-stripping limits
          count from the record date; without one the ex-date is used and the tax row says so.
        </p>
      )}
      {isinChange && (
        <p className="text-sm text-ink-muted leading-snug">
          Old statements and imports still find this holding under its old ISIN. Nothing is moved.
        </p>
      )}

      {previewError && (
        <Callout tone="error">{previewError}</Callout>
      )}
      {preview && (
        <PreviewTable
          preview={preview}
          privacy={privacy}
          heading="What this will do"
          wholeUnits={wholeUnits}
          actionKind={form.kind}
        />
      )}
      {previewing && !preview && <p className="text-sm text-ink-muted">Working out the effect…</p>}

      {needsTick && preview && (
        <div className="rounded-box border border-warning/60 p-2">
          <Checkbox
            checked={confirmed}
            onCheckedChange={setConfirmed}
            label={<>Yes, {form.received} new for every {form.held} held is what the company announced.</>}
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={!canSave}>
          {saving ? "Saving…" : editing ? "Save changes" : "Save corporate action"}
        </Button>
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
};

const SavedAction: React.FC<{
  action: CorporateActionDto;
  busy: boolean;
  wholeUnits: boolean;
  onEdit: () => void;
  onDelete: () => void;
}> = ({ action, busy, wholeUnits, onEdit, onDelete }) => {
  const today = todayIst();
  return (
    <li className="p-2.5 rounded-box border border-rule bg-surface space-y-1.5 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="font-semibold text-base">{action.description}</div>
        <div className="flex items-center gap-1 shrink-0">
          {isEditableActionKind(action.action_kind) && (
            <IconButton size="sm" disabled={busy} onClick={onEdit} label={`Edit ${action.description}`}>
              <Pencil />
            </IconButton>
          )}
          <IconButton
            size="sm"
            disabled={busy}
            onClick={onDelete}
            label={`Delete ${action.description}`}
            variant="ghost-danger"
          >
            <Trash2 />
          </IconButton>
        </div>
      </div>
      <div className="text-ink-muted">
        Ex-date <span className="font-mono-figure">{action.ex_date}</span>
        {action.action_kind === "BONUS" && (
          <>
            {" · "}
            {action.record_date ? (
              <>
                Record <span className="font-mono-figure">{action.record_date}</span>
              </>
            ) : (
              <>No record date (ex-date used)</>
            )}
          </>
        )}
        {action.action_kind === "BONUS" &&
          (action.allotment_date ? (
            <>
              {" "}
              · Allotted <span className="font-mono-figure">{action.allotment_date}</span>
            </>
          ) : (
            <> · No allotment date</>
          ))}
        {" · "}
        {action.source_label}
      </div>
      {action.date_used_note && (
        <p className="text-sm text-ink-muted leading-snug">{action.date_used_note}</p>
      )}
      {action.action_kind === "BONUS" && action.record_date_note && (
        <p className="text-sm text-ink-muted leading-snug">{action.record_date_note}</p>
      )}
      {action.effects.length > 0 && (
        <ul className="space-y-1 text-sm">
          {action.effects.map((e) => {
            const pending = e.credited_on > today;
            return (
              <li key={e.account_label}>
                <span className="font-normal">{e.account_label}:</span> held {formatUnits(e.units_held)},{" "}
                {pending ? "will get" : "got"}{" "}
                <strong>
                  {formatUnits(e.credited_units)} new {unitWord(e.credited_units, wholeUnits)}
                </strong>
                {pending ? ` on ${formatDayMonth(e.credited_on)}` : ""}
                {e.note && <span className="block text-ink-muted">{e.note}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
};

const HistoryList: React.FC<{ instrumentId: number; selectedPan?: string; version: number }> = ({
  instrumentId,
  selectedPan,
  version,
}) => {
  const [rows, setRows] = useState<CorporateActionDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    const pan = selectedPan ? `&pan_id=${encodeURIComponent(selectedPan)}` : "";
    apiJson<CorporateActionDto[]>(
      `/api/corporate-actions?instrument_id=${instrumentId}&include_history=true${pan}`,
      { signal: ac.signal }
    )
      .then((res) => setRows(res.filter((r) => r.status !== "live")))
      .catch((err) => {
        if ((err as { name?: string })?.name !== "AbortError") setError(errorText(err, "Could not load the history."));
      });
    return () => ac.abort();
  }, [instrumentId, selectedPan, version]);
  if (error) return <p className="text-sm text-error">{error}</p>;
  if (rows === null) return <p className="text-sm text-ink-muted">Loading…</p>;
  if (rows.length === 0) return <p className="text-sm text-ink-muted">Nothing was changed or deleted.</p>;
  return (
    <ul className="space-y-1.5 text-sm">
      {[...rows]
        .sort((a, b) => (b.retired_at ?? "").localeCompare(a.retired_at ?? ""))
        .map((r) => (
          <li key={r.id} className="p-2 rounded-box border border-dashed border-rule">
            <span className="font-semibold">{r.status === "deleted" ? "Deleted" : "Changed"}</span>{" "}
            {r.retired_at ? formatIstDate(r.retired_at) : ""}: {r.description}, ex-date{" "}
            <span className="font-mono-figure">{r.ex_date}</span>
            {r.action_kind === "BONUS" && r.record_date && (
              <>
                , record date <span className="font-mono-figure">{r.record_date}</span>
              </>
            )}
            {r.allotment_date && (
              <>
                , allotted <span className="font-mono-figure">{r.allotment_date}</span>
              </>
            )}
            <span className="block text-xs text-ink-muted">
              {r.source_label}, saved {formatIstDate(r.created_at)}
            </span>
          </li>
        ))}
    </ul>
  );
};

/** Corporate actions of one holding: list, add, edit, delete, and the history of changes. */
export const CorporateActions: React.FC<CorporateActionsProps> = ({
  instrumentId,
  actions,
  canAdd,
  wholeUnits,
  allotmentLeadDays,
  selectedPan,
  privacy,
  bonusCreditPrefills = [],
  bonusCreditNotes = [],
  openBonusCreditDate = null,
  onOpenedBonusCredit,
  onChanged,
}) => {
  const [formFor, setFormFor] = useState<"new" | number | null>(null);
  const [prefill, setPrefill] = useState<BonusCreditPrefill | null>(null);
  const [deleting, setDeleting] = useState<CorporateActionDto | null>(null);
  const [deletePreview, setDeletePreview] = useState<PreviewResponse | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setFormFor(null);
    setPrefill(null);
    setDeleting(null);
    setHistoryOpen(false);
  }, [instrumentId]);

  useEffect(() => {
    if (!openBonusCreditDate) return;
    const target =
      bonusCreditPrefills.find((p) => p.credit_date === openBonusCreditDate) ??
      bonusCreditPrefills[0];
    if (!target) return;
    setDeleting(null);
    setPrefill(target);
    setFormFor("new");
    onOpenedBonusCredit?.();
  }, [openBonusCreditDate, bonusCreditPrefills, onOpenedBonusCredit]);

  const startDelete = async (action: CorporateActionDto) => {
    setFormFor(null);
    setDeleting(action);
    setDeletePreview(null);
    setDeleteError(null);
    const qs = selectedPan ? `?pan_id=${encodeURIComponent(selectedPan)}` : "";
    try {
      setDeletePreview(
        await apiJson<PreviewResponse>(`/api/corporate-actions/${action.id}/delete-preview${qs}`)
      );
    } catch (err) {
      setDeleteError(errorText(err, "Could not work out the effect."));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await apiJson(`/api/corporate-actions/${deleting.id}`, { method: "DELETE" });
      setDeleting(null);
      setVersion((v) => v + 1);
      await onChanged();
    } catch (err) {
      setDeleteError(errorText(err, "Failed to delete the corporate action."));
    } finally {
      setDeleteBusy(false);
    }
  };

  const editing = typeof formFor === "number" ? (actions.find((a) => a.id === formFor) ?? null) : null;

  return (
    <section className="space-y-2" aria-label="Corporate actions">
      <div className="flex items-center justify-between">
        <h4 className="font-semibold text-base">Corporate actions ({actions.length})</h4>
        {canAdd && formFor === null && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden />}
            onClick={() => {
              setDeleting(null);
              setPrefill(null);
              setFormFor("new");
            }}
          >
            Add corporate action
          </Button>
        )}
      </div>

      {(bonusCreditPrefills.length > 0 || bonusCreditNotes.length > 0) && formFor === null && (
        <div role="note">
          <Callout tone="warning" title="Statement bonus credit">
          {bonusCreditPrefills.length > 0 && (
            <p className="leading-snug">
              A bonus credit from a statement has no saved bonus action, so bonus stripping may apply
              to a loss around it. Save the bonus with its record date; matching statement credits
              are counted with the saved bonus, never added on top.
            </p>
          )}
          {bonusCreditNotes.map((note) => (
            <p key={note} className="mt-1.5 leading-snug">
              {note}
            </p>
          ))}
          <ul className="mt-1.5 space-y-1 text-ink">
            {bonusCreditPrefills.map((p) => (
              <li key={`${p.credit_date}-${p.account_labels?.join(",") ?? ""}`} className="flex flex-wrap items-center gap-2">
                <span>
                  {formatUnits(p.units)} {unitWord(p.units, wholeUnits)} credited on{" "}
                  <span className="font-mono-figure">{p.credit_date}</span>
                  {(p.account_labels?.length ?? 0) > 0 && (
                    <span className="block text-xs text-ink-muted">
                      {p.account_labels?.join(", ")}
                    </span>
                  )}
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    setDeleting(null);
                    setPrefill(p);
                    setFormFor("new");
                  }}
                >
                  Save bonus with record date
                </Button>
              </li>
            ))}
          </ul>
          </Callout>
        </div>
      )}

      {formFor !== null && (editing !== null || formFor === "new") && (
        <ActionForm
          key={formFor === "new" ? `new-${prefill?.credit_date ?? "empty"}` : formFor}
          instrumentId={instrumentId}
          editing={editing}
          prefill={prefill}
          selectedPan={selectedPan}
          privacy={privacy}
          wholeUnits={wholeUnits}
          allotmentLeadDays={allotmentLeadDays}
          onSaved={async () => {
            setFormFor(null);
            setPrefill(null);
            setVersion((v) => v + 1);
            await onChanged();
          }}
          onCancel={() => {
            setFormFor(null);
            setPrefill(null);
          }}
        />
      )}

      {actions.length === 0 && formFor === null && (
        <p className="text-sm text-ink-muted">No corporate action is saved for this holding.</p>
      )}
      <ul className="space-y-2">
        {actions.map((a) => (
          <React.Fragment key={a.id}>
            <SavedAction
              action={a}
              busy={deleteBusy}
              wholeUnits={wholeUnits}
              onEdit={() => {
                setDeleting(null);
                setPrefill(null);
                setFormFor(a.id);
              }}
              onDelete={() => void startDelete(a)}
            />
            {deleting?.id === a.id && (
              <li
                role="group"
                aria-label="Confirm delete"
                className="p-2.5 rounded-box border border-error/60 bg-surface space-y-2 text-sm"
              >
                <div className="font-semibold">Delete this {actionKindWord(a.action_kind)}?</div>
                {deleteError && (
                  <Callout tone="error">{deleteError}</Callout>
                )}
                {deletePreview ? (
                  <PreviewTable
                    preview={deletePreview}
                    privacy={privacy}
                    heading="After deleting"
                    wholeUnits={wholeUnits}
                    actionKind={deleting.action_kind}
                  />
                ) : (
                  !deleteError && <p className="text-ink-muted">Working out the effect…</p>
                )}
                <p className="text-sm text-ink-muted leading-snug">
                  The lots go back to what they were before this action. It stays in the history below, and no
                  import will bring it back.
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => void confirmDelete()}
                    disabled={deleteBusy || deletePreview === null}
                  >
                    {deleteBusy ? "Deleting…" : "Delete"}
                  </Button>
                  <Button size="sm" onClick={() => setDeleting(null)}>
                    Keep it
                  </Button>
                </div>
              </li>
            )}
          </React.Fragment>
        ))}
      </ul>

      <div>
        <Button
          variant="link"
          size="sm"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((v) => !v)}
        >
          {historyOpen ? "Hide earlier versions and deleted actions" : "Show earlier versions and deleted actions"}
        </Button>
        {historyOpen && (
          <div className="mt-1.5">
            <HistoryList instrumentId={instrumentId} selectedPan={selectedPan} version={version} />
          </div>
        )}
      </div>
    </section>
  );
};
