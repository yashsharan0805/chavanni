import React, { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  beforeEpfTaxableStart,
  changedEventFields,
  eventEditSavedMessage,
  eventFormValues,
  type EventEditPayload,
} from "../../lib/eventEdit";
import { QualityBadge } from "../common/QualityBadge";
import { ShortfallNotice } from "../common/ShortfallNotice";
import { makeSaveKey } from "../../lib/saveKey";
import type { HoldingsEventsState } from "../../hooks/useHoldingsEvents";
import { editEventTypesForKind } from "../../lib/manualAccounts";

const EDIT_EVENT_TYPES = [
  "OPENING_LOT",
  "BUY",
  "SELL",
  "SWITCH_IN",
  "SWITCH_IN_MERGER",
  "SEGREGATION",
  "SWITCH_OUT",
  "REDEMPTION",
  "DIVIDEND",
  "DIVIDEND_REINVEST",
  "INTEREST",
  "CONTRIBUTION",
  "WITHDRAWAL",
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "SGB_ISSUE",
  "RSU_VEST",
];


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
  const unitFieldClass = ["fixed_deposit", "savings_account"].includes(editingEv.instrument_kind ?? "") ? "hidden" : "block space-y-0.5";
  return (
            <form
              noValidate
              onSubmit={async (e) => {
                e.preventDefault();
                setActionBusy(true);
                setActionErr(null);
                setEditShortfall(null);
                const original = eventFormValues(editingEv);
                const payload = { ...changedEventFields(original, editDraft), save_key: saveKey };
                try {
                  await onEditEvent(editingEv.id, payload);
                  setSaveKey(makeSaveKey());
                  setActionMsg(
                    eventEditSavedMessage(
                      original,
                      editDraft,
                      editingEv.id,
                      editingEv.instrument_name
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
              className="cv-card p-3.5 border-[var(--cv-accent)] space-y-2.5 text-[13px]"
            >
              <div className="font-semibold">
                Edit transaction #{editingEv.id} · {editingEv.instrument_name}
              </div>
              {editingEv.quality && (
                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <QualityBadge quality={editingEv.quality} subject="Transaction" compact />
                  <span className="text-[var(--cv-ink-muted)]">
                    Changing the amount here does not mark it as known.
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
                <label className="block space-y-0.5">
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Event type</span>
                  <select
                    value={editDraft.event_type}
                    onChange={(e) => setEditDraft({ ...editDraft, event_type: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  >
                    {editEventTypesForKind(
                      editingEv.instrument_kind,
                      editDraft.event_type,
                      EDIT_EVENT_TYPES,
                      editingEv.event_type === "OPENING_LOT" && editingEv.statement_units != null
                    ).map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-0.5">
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Trade date</span>
                  <input
                    type="date"
                    required
                    value={editDraft.trade_date}
                    onChange={(e) => setEditDraft({ ...editDraft, trade_date: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  />
                </label>
                <label className={unitFieldClass}>
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Units</span>
                  <input
                    type="text"
                    required
                    placeholder="Units"
                    value={editDraft.quantity}
                    onChange={(e) => setEditDraft({ ...editDraft, quantity: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  />
                </label>
                <label className={unitFieldClass}>
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Price</span>
                  <input
                    type="text"
                    required
                    placeholder="Price"
                    value={editDraft.price}
                    onChange={(e) => setEditDraft({ ...editDraft, price: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  />
                </label>
                <label className="block space-y-0.5">
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Amount</span>
                  <input
                    type="text"
                    required
                    placeholder="Amount"
                    value={editDraft.amount}
                    onChange={(e) => setEditDraft({ ...editDraft, amount: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  />
                </label>
                <label className={unitFieldClass}>
                  <span className="block text-[11px] text-[var(--cv-ink-muted)]">Fees</span>
                  <input
                    type="text"
                    required
                    placeholder="Fees"
                    value={editDraft.fees}
                    onChange={(e) => setEditDraft({ ...editDraft, fees: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                  />
                </label>
                {editingEv.instrument_kind === "epf" && editDraft.event_type === "CONTRIBUTION" && (
                  <>
                    <label className="block space-y-0.5">
                      <span className="block text-[11px] text-[var(--cv-ink-muted)]">
                        Employee amount (₹)
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional"
                        value={editDraft.employee_amount}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, employee_amount: e.target.value })
                        }
                        className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="block text-[11px] text-[var(--cv-ink-muted)]">
                        Employer amount (₹)
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional"
                        value={editDraft.employer_amount}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, employer_amount: e.target.value })
                        }
                        className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                      />
                    </label>
                    <p className="col-span-2 text-[11px] text-[var(--cv-ink-muted)]">
                      Employee + employer must add up to the total amount. Leave both empty if
                      unknown; the interest split will be marked estimated.
                    </p>
                  </>
                )}
                {editingEv.instrument_kind === "epf" && editDraft.event_type === "OPENING_LOT" && (
                  <>
                    <label className="block space-y-0.5 col-span-2 md:col-span-3">
                      <span className="block text-[11px] text-[var(--cv-ink-muted)]">
                        Part of this balance in the taxable account (₹)
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Optional; leave blank if unknown"
                        value={editDraft.taxable_corpus}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, taxable_corpus: e.target.value })
                        }
                        className="w-full px-2 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                      />
                    </label>
                    <p className="col-span-2 text-[11px] text-[var(--cv-ink-muted)]">
                      {beforeEpfTaxableStart(editDraft.trade_date)
                        ? "An opening balance before 1 April 2021 is all non-taxable."
                        : "Optional. The part of this opening balance already in the taxable account; leave blank if you don't know, and interest on it will be shown as unknown."}
                    </p>
                  </>
                )}
              </div>
              {editHint && (
                <p className="text-[11px] text-[var(--cv-ink-muted)]" aria-live="polite">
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
                        ...changedEventFields(original, editDraft),
                        confirm_shortfall: true,
                        save_key: saveKey,
                      };
                      await onEditEvent(editShortfall.eventId, payload);
                      setActionMsg(
                        eventEditSavedMessage(
                          original,
                          editDraft,
                          editShortfall.eventId,
                          editingEv.instrument_name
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
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="px-3 py-1.5 rounded-[2px] bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] text-[12px] font-semibold disabled:opacity-50"
                >
                  {actionBusy ? "Saving…" : "Save changes"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingEv(null);
                    setActionErr(null);
                    setEditShortfall(null);
                  }}
                  className="px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule)] text-[12px]"
                >
                  Cancel
                </button>
              </div>
            </form>
  );
};
