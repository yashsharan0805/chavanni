import React, { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  beforeEpfTaxableStart,
  editEventChanges,
  eventEditSavedMessage,
  eventFormValues,
  type EventEditPayload,
} from "../../lib/eventEdit";
import { QualityBadge } from "../common/QualityBadge";
import { ShortfallNotice } from "../common/ShortfallNotice";
import { makeSaveKey } from "../../lib/saveKey";
import type { HoldingsEventsState } from "../../hooks/useHoldingsEvents";
import { editEventTypesForKind } from "../../lib/manualAccounts";
import { manualFieldPlan } from "../../lib/manualEntry";
import { hasQualityBadge } from "../../lib/quality";
import { Button, Card, Field, Input, Select } from "../ui";


export const HoldingsEventEditForm: React.FC<{
  ev: HoldingsEventsState;
  onEditEvent: (eventId: number, payload: EventEditPayload) => Promise<void>;
}> = ({ ev, onEditEvent }) => {
  const {
    editingEv,
    editDraft,
    setEditDraft,
    editHint,
    editShortfall,
    setEditShortfall,
    actionBusy,
    setActionBusy,
    setActionErr,
    setActionMsg,
    setEditingEv,
  } = ev;
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  useEffect(() => {
    setSaveKey(makeSaveKey());
  }, [editingEv?.id]);
  if (!editingEv) return null;
  const plan = manualFieldPlan(editingEv.instrument_kind ?? "", editDraft.event_type);
  return (
            <Card as="form"
              noValidate
              onSubmit={async (e) => {
                e.preventDefault();
                setActionBusy(true);
                setActionErr(null);
                setEditShortfall(null);
                const original = eventFormValues(editingEv);
                const payload = {
                  ...editEventChanges(original, editDraft, editingEv.instrument_kind),
                  save_key: saveKey,
                };
                try {
                  await onEditEvent(editingEv.id, payload);
                  setSaveKey(makeSaveKey());
                  setActionMsg(
                    eventEditSavedMessage(
                      original,
                      editDraft,
                      editingEv.id,
                      editingEv.instrument_name,
                      editingEv.instrument_kind
                    )
                  );
                  setEditingEv(null);
                } catch (err) {
                  if (err instanceof ApiError && err.status === 409 && err.shortfalls.length > 0) {
                    setEditShortfall({
                      shortfalls: err.shortfalls,
                      message: err.message,
                      eventId: editingEv.id,
                    });
                  } else {
                    setActionErr(
                      err instanceof Error ? err.message : "Failed to update transaction"
                    );
                  }
                } finally {
                  setActionBusy(false);
                }
              }}
              className="p-3.5 border-accent space-y-2.5 text-base"
            >
              <div className="font-semibold">
                Edit transaction #{editingEv.id} · {editingEv.instrument_name}
              </div>
              {hasQualityBadge(editingEv.quality) && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <QualityBadge quality={editingEv.quality} subject="Transaction" compact />
                  {(!editingEv.cost_known || !editingEv.acquired_known) && (
                    <span className="text-ink-muted">
                      Changing the amount here does not mark it as known.
                    </span>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
                <Field label="Event type">
                  <Select
                    label="Event type"
                    size="sm"
                    value={editDraft.event_type}
                    onValueChange={(v) => setEditDraft({ ...editDraft, event_type: v })}
                    options={editEventTypesForKind(
                      editingEv.instrument_kind,
                      editingEv.event_type,
                      undefined,
                      editingEv.event_type === "OPENING_LOT" && editingEv.statement_units != null
                    ).map((t) => ({ value: t, label: t }))}
                  />
                </Field>
                <Field label="Trade date">
                  <Input
                    size="sm"
                    type="date"
                    required
                    value={editDraft.trade_date}
                    onChange={(e) => setEditDraft({ ...editDraft, trade_date: e.target.value })}
                  />
                </Field>
                {plan.showQuantity && (
                <Field label="Units">
                  <Input
                    size="sm"
                    type="text"
                    required
                    placeholder="Units"
                    value={editDraft.quantity}
                    onChange={(e) => setEditDraft({ ...editDraft, quantity: e.target.value })}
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
                    value={editDraft.price}
                    onChange={(e) => setEditDraft({ ...editDraft, price: e.target.value })}
                  />
                </Field>
                )}
                <Field label={plan.mode === "units" ? "Amount" : plan.amountLabel}>
                  <Input
                    size="sm"
                    type="text"
                    required
                    placeholder={plan.mode === "units" ? "Amount" : plan.amountPlaceholder}
                    value={editDraft.amount}
                    onChange={(e) => setEditDraft({ ...editDraft, amount: e.target.value })}
                  />
                </Field>
                {plan.mode === "units" && (
                <Field label="Fees">
                  <Input
                    size="sm"
                    type="text"
                    required
                    placeholder="Fees"
                    value={editDraft.fees}
                    onChange={(e) => setEditDraft({ ...editDraft, fees: e.target.value })}
                  />
                </Field>
                )}
                {editingEv.instrument_kind === "epf" && editDraft.event_type === "CONTRIBUTION" && (
                  <>
                    <Field label="Employee amount (₹)">
                      <Input
                        size="sm"
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional"
                        value={editDraft.employee_amount}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, employee_amount: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="Employer amount (₹)">
                      <Input
                        size="sm"
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional"
                        value={editDraft.employer_amount}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, employer_amount: e.target.value })
                        }
                      />
                    </Field>
                    <p className="col-span-2 text-xs text-ink-muted">
                      Employee + employer must add up to the total amount. Leave both empty if
                      unknown; the interest split will be marked estimated.
                    </p>
                  </>
                )}
                {editingEv.instrument_kind === "epf" && editDraft.event_type === "OPENING_LOT" && (
                  <>
                    <Field label="Part of this balance in the taxable account (₹)" className="col-span-2 md:col-span-3">
                      <Input
                        size="sm"
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional; leave blank if unknown"
                        value={editDraft.taxable_corpus}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, taxable_corpus: e.target.value })
                        }
                      />
                    </Field>
                    <p className="col-span-2 text-xs text-ink-muted">
                      {beforeEpfTaxableStart(editDraft.trade_date)
                        ? "An opening balance before 1 April 2021 is all non-taxable."
                        : "Optional. The part of this opening balance already in the taxable account; leave blank if you don't know, and interest on it will be shown as unknown."}
                    </p>
                  </>
                )}
              </div>
              {editHint && (
                <p className="text-xs text-ink-muted" aria-live="polite">
                  {editHint}
                </p>
              )}
              {editShortfall && editShortfall.eventId === editingEv.id && (
                <ShortfallNotice
                  shortfalls={editShortfall.shortfalls}
                  message={editShortfall.message}
                  busy={actionBusy}
                  confirmLabel="Record anyway"
                  onConfirm={async () => {
                    setActionBusy(true);
                    setActionErr(null);
                    try {
                      const original = eventFormValues(editingEv);
                      const payload = {
                        ...editEventChanges(original, editDraft, editingEv.instrument_kind),
                        confirm_shortfall: true,
                        save_key: saveKey,
                      };
                      await onEditEvent(editShortfall.eventId, payload);
                      setActionMsg(
                        eventEditSavedMessage(
                          original,
                          editDraft,
                          editShortfall.eventId,
                          editingEv.instrument_name,
                          editingEv.instrument_kind
                        )
                      );
                      setEditShortfall(null);
                      setEditingEv(null);
                    } catch (err) {
                      setActionErr(
                        err instanceof Error ? err.message : "Failed to update transaction"
                      );
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  onCancel={() => setEditShortfall(null)}
                />
              )}
              <div className="flex items-center gap-2">
                <Button type="submit" variant="primary" disabled={actionBusy}>
                  {actionBusy ? "Saving…" : "Save changes"}
                </Button>
                <Button
                  onClick={() => {
                    setEditingEv(null);
                    setActionErr(null);
                    setEditShortfall(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </Card>
  );
};
