import React, { useEffect, useState } from "react";
import type { components } from "../../api/schema";
import { ApiError, type Shortfall } from "../../lib/api";
import {
  beforeEpfTaxableStart,
  editEventChanges,
  eventEditHint,
  eventFormValues,
  type EventEditPayload,
  type EventFormValues,
} from "../../lib/eventEdit";
import { ShortfallNotice } from "../common/ShortfallNotice";
import { editEventTypesForKind } from "../../lib/manualAccounts";
import { manualFieldPlan } from "../../lib/manualEntry";
import { makeSaveKey } from "../../lib/saveKey";
import { Button, Field, Input, Select } from "../ui";


type HoldingDetailResponse = components["schemas"]["HoldingDetailResponse"];

export const HoldingEventEditForm: React.FC<{
  detail: HoldingDetailResponse;
  editingEvId: number | null;
  evDraft: EventFormValues;
  setEvDraft: React.Dispatch<React.SetStateAction<EventFormValues>>;
  mutBusy: boolean;
  setMutBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setMutErr: React.Dispatch<React.SetStateAction<string | null>>;
  editShortfall: {
    shortfalls: Shortfall[];
    message: string;
    eventId: number;
  } | null;
  setEditShortfall: React.Dispatch<React.SetStateAction<{
    shortfalls: Shortfall[];
    message: string;
    eventId: number;
  } | null>>;
  onEditEvent: (eventId: number, payload: EventEditPayload) => Promise<void>;
  setEditingEvId: React.Dispatch<React.SetStateAction<number | null>>;
}> = ({
  detail,
  editingEvId,
  evDraft,
  setEvDraft,
  mutBusy,
  setMutBusy,
  setMutErr,
  editShortfall,
  setEditShortfall,
  onEditEvent,
  setEditingEvId,
}) => {
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  const [baseline, setBaseline] = useState<EventFormValues | null>(null);
  useEffect(() => {
    setSaveKey(makeSaveKey());
    if (editingEvId === null) {
      setBaseline(null);
      return;
    }
    const edited = detail.events.find((e) => e.id === editingEvId);
    setBaseline(edited ? eventFormValues(edited) : null);
    // Capture the row's values when editing starts, not on every data refresh (#181): a retry
    // after a lost answer must send the same change payload as the first attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingEvId]);
  if (editingEvId === null) return null;
  const original = detail.events.find((e) => e.id === editingEvId);
  const baseValues = baseline ?? (original ? eventFormValues(original) : null);
  const plan = manualFieldPlan(detail.holding.kind, evDraft.event_type);
  const hint = baseValues ? eventEditHint(baseValues, evDraft, detail.holding.kind) : null;
  return (
                  <form
                    noValidate
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setMutBusy(true);
                      setMutErr(null);
                      setEditShortfall(null);
                      const payload = baseValues
                        ? {
                            ...editEventChanges(baseValues, evDraft, detail.holding.kind),
                            save_key: saveKey,
                          }
                        : { ...evDraft, save_key: saveKey };
                      try {
                        await onEditEvent(editingEvId, payload);
                        setSaveKey(makeSaveKey());
                        setEditingEvId(null);
                      } catch (err) {
                        if (err instanceof ApiError && err.status === 409 && err.shortfalls.length > 0) {
                          setEditShortfall({
                            shortfalls: err.shortfalls,
                            message: err.message,
                            eventId: editingEvId,
                          });
                        } else {
                          setMutErr(
                            err instanceof Error ? err.message : "Failed to update transaction"
                          );
                        }
                      } finally {
                        setMutBusy(false);
                      }
                    }}
                    className="p-2.5 rounded-box border border-accent bg-surface space-y-2 text-sm"
                  >
                    <div className="font-semibold">Edit transaction #{editingEvId}</div>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                      <Field label="Event type">
                        <Select
                          label="Event type"
                          size="sm"
                          value={evDraft.event_type}
                          onValueChange={(v) => setEvDraft({ ...evDraft, event_type: v })}
                          options={editEventTypesForKind(
                            detail.holding.kind,
                            baseValues?.event_type ?? evDraft.event_type,
                            undefined,
                            Boolean(
                              original &&
                                original.event_type === "OPENING_LOT" &&
                                original.statement_units != null
                            )
                          ).map((t) => ({ value: t, label: t }))}
                        />
                      </Field>
                      <Field label="Trade date">
                        <Input
                          size="sm"
                          type="date"
                          required
                          value={evDraft.trade_date}
                          onChange={(e) => setEvDraft({ ...evDraft, trade_date: e.target.value })}
                        />
                      </Field>
                      {plan.showQuantity && (
                      <Field label="Units">
                        <Input
                          size="sm"
                          type="text"
                          required
                          placeholder="Units"
                          value={evDraft.quantity}
                          onChange={(e) => setEvDraft({ ...evDraft, quantity: e.target.value })}
                        />
                      </Field>
                      )}
                      {plan.showPrice && (
                      <Field label="Price">
                        <Input
                          size="sm"
                          type="text"
                          required
                          placeholder="Price"
                          value={evDraft.price}
                          onChange={(e) => setEvDraft({ ...evDraft, price: e.target.value })}
                        />
                      </Field>
                      )}
                      <Field label={plan.mode === "units" ? "Amount" : plan.amountLabel}>
                        <Input
                          size="sm"
                          type="text"
                          required
                          placeholder={plan.mode === "units" ? "Amount" : plan.amountPlaceholder}
                          value={evDraft.amount}
                          onChange={(e) => setEvDraft({ ...evDraft, amount: e.target.value })}
                        />
                      </Field>
                      {plan.mode === "units" && (
                      <Field label="Fees">
                        <Input
                          size="sm"
                          type="text"
                          required
                          placeholder="Fees"
                          value={evDraft.fees}
                          onChange={(e) => setEvDraft({ ...evDraft, fees: e.target.value })}
                        />
                      </Field>
                      )}
                      {detail.holding.kind === "epf" && evDraft.event_type === "CONTRIBUTION" && (
                        <>
                          <Field label="Employee amount (₹)">
                            <Input
                              size="sm"
                              type="text"
                              inputMode="decimal"
                              placeholder="Optional"
                              value={evDraft.employee_amount}
                              onChange={(e) =>
                                setEvDraft({ ...evDraft, employee_amount: e.target.value })
                              }
                            />
                          </Field>
                          <Field label="Employer amount (₹)">
                            <Input
                              size="sm"
                              type="text"
                              inputMode="decimal"
                              placeholder="Optional"
                              value={evDraft.employer_amount}
                              onChange={(e) =>
                                setEvDraft({ ...evDraft, employer_amount: e.target.value })
                              }
                            />
                          </Field>
                          <p className="col-span-2 text-xs text-ink-muted">
                            Employee + employer must add up to the total amount. Leave both empty
                            if unknown; the interest split will be marked estimated.
                          </p>
                        </>
                      )}
                      {detail.holding.kind === "epf" && evDraft.event_type === "OPENING_LOT" && (
                        <>
                          <Field label="Part of this balance in the taxable account (₹)">
                            <Input
                              size="sm"
                              type="text"
                              inputMode="decimal"
                              placeholder="Optional; leave blank if unknown"
                              value={evDraft.taxable_corpus}
                              onChange={(e) =>
                                setEvDraft({ ...evDraft, taxable_corpus: e.target.value })
                              }
                            />
                          </Field>
                          <p className="col-span-2 text-xs text-ink-muted">
                            {beforeEpfTaxableStart(evDraft.trade_date)
                              ? "An opening balance before 1 April 2021 is all non-taxable."
                              : "Optional. The part of this opening balance already in the taxable account; leave blank if you don't know, and interest on it will be shown as unknown."}
                          </p>
                        </>
                      )}
                    </div>
                    {hint && (
                      <p className="text-xs text-ink-muted" aria-live="polite">
                        {hint}
                      </p>
                    )}
                    {editShortfall && editShortfall.eventId === editingEvId && (
                      <ShortfallNotice
                        shortfalls={editShortfall.shortfalls}
                        message={editShortfall.message}
                        busy={mutBusy}
                        confirmLabel="Record anyway"
                        onConfirm={async () => {
                          setMutBusy(true);
                          setMutErr(null);
                          try {
                            const payload: EventEditPayload = baseValues
                              ? {
                                  ...editEventChanges(baseValues, evDraft, detail.holding.kind),
                                  confirm_shortfall: true,
                                  save_key: saveKey,
                                }
                              : { ...evDraft, confirm_shortfall: true, save_key: saveKey };
                            await onEditEvent(editShortfall.eventId, payload);
                            setEditShortfall(null);
                            setEditingEvId(null);
                          } catch (err) {
                            setMutErr(
                              err instanceof Error ? err.message : "Failed to update transaction"
                            );
                          } finally {
                            setMutBusy(false);
                          }
                        }}
                        onCancel={() => setEditShortfall(null)}
                      />
                    )}
                    <div className="flex items-center gap-2">
                      <Button type="submit" variant="primary" size="sm" disabled={mutBusy}>
                        {mutBusy ? "Saving…" : "Save changes"}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setMutErr(null);
                          setEditShortfall(null);
                          setEditingEvId(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
  );
};
