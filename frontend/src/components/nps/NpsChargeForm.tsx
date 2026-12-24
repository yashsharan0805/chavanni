import React, { useEffect, useMemo, useState } from "react";
import { apiJson, ApiError, type Shortfall } from "../../lib/api";
import { ShortfallNotice } from "../common/ShortfallNotice";
import { Button, Field, Input, NativeSelect } from "../ui";
import {
  accountsForHolding,
  todayIstDate,
  type NpsAccount,
  type NpsHolding,
} from "./npsShared";
import { accountNameWithOwner } from "../../lib/pan";
import { makeSaveKey } from "../../lib/saveKey";

export interface NpsChargeFormProps {
  accounts: NpsAccount[];
  holdings: NpsHolding[];
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

export const NpsChargeForm: React.FC<NpsChargeFormProps> = ({
  accounts,
  holdings,
  onSaved,
  onError,
}) => {
  const [form, setForm] = useState(() => {
    const first = holdings[0];
    const matching = first ? accountsForHolding(accounts, first) : [];
    return {
      account_id: matching.length === 1 ? String(matching[0].id) : "",
      instrument_id: first ? String(first.instrument_id) : "",
      trade_date: todayIstDate(),
      quantity: "",
    };
  });
  const [busy, setBusy] = useState(false);
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  const [shortfall, setShortfall] = useState<{
    shortfalls: Shortfall[];
    message: string;
  } | null>(null);
  const holding = useMemo(
    () => holdings.find((h) => String(h.instrument_id) === form.instrument_id),
    [holdings, form.instrument_id]
  );
  const matchingAccounts = useMemo(
    () => accountsForHolding(accounts, holding),
    [accounts, holding]
  );
  const selectedAccount = useMemo(
    () => matchingAccounts.find((a) => String(a.id) === form.account_id) || null,
    [matchingAccounts, form.account_id]
  );
  const submit = async (confirmShortfall: boolean) => {
    const account = selectedAccount;
    if (!account) return;
    setBusy(true);
    try {
      await apiJson("/api/nps/charges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pan: account.owner_pan,
          account_id: String(account.id),
          instrument_id: Number(form.instrument_id),
          trade_date: form.trade_date,
          quantity: form.quantity,
          save_key: saveKey,
          ...(confirmShortfall ? { confirm_shortfall: true } : {}),
        }),
      });
      setShortfall(null);
      setSaveKey(makeSaveKey());
      await onSaved("Charge recorded. Units were cancelled with no taxable sale.");
      setForm((prev) => ({ ...prev, quantity: "" }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.shortfalls.length > 0) {
        setShortfall({ shortfalls: err.shortfalls, message: err.message });
      } else {
        onError(err instanceof Error ? err.message : "Could not record charge");
      }
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!form.instrument_id && holdings.length > 0) {
      const first = holdings[0];
      const matching = accountsForHolding(accounts, first);
      setForm((prev) => ({
        ...prev,
        instrument_id: String(first.instrument_id),
        account_id:
          matching.length === 1
            ? String(matching[0].id)
            : matching.some((a) => String(a.id) === prev.account_id)
            ? prev.account_id
            : "",
      }));
    }
  }, [accounts, holdings, form.instrument_id]);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        await submit(false);
      }}
      className="space-y-2"
    >
      {holdings.length === 0 && (
        <p className="text-sm text-warning">
          Record a contribution first; a charge cancels existing units.
        </p>
      )}
      {shortfall && (
        <ShortfallNotice
          shortfalls={shortfall.shortfalls}
          message={shortfall.message}
          busy={busy}
          confirmLabel="Record anyway"
          onConfirm={async () => {
            await submit(true);
          }}
          onCancel={() => setShortfall(null)}
        />
      )}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
        <Field label="Scheme" className="sm:col-span-2">
          <NativeSelect
            required
            value={form.instrument_id}
            onChange={(e) => {
              const inst = e.target.value;
              const h = holdings.find((x) => String(x.instrument_id) === inst);
              const matching = accountsForHolding(accounts, h);
              setForm({
                ...form,
                instrument_id: inst,
                account_id:
                  matching.length === 1
                    ? String(matching[0].id)
                    : matching.some((a) => String(a.id) === form.account_id)
                    ? form.account_id
                    : "",
              });
            }}
          >
            <option value="">Select scheme…</option>
            {holdings.map((h) => (
              <option key={h.instrument_id} value={h.instrument_id}>
                {h.name} ({h.nps_details?.scheme_code})
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Units cancelled">
          <Input
            required
            inputMode="decimal"
            value={form.quantity}
            onChange={(e) => setForm({ ...form, quantity: e.target.value })}
          />
        </Field>
        <Field label="Date">
          <Input
            required
            type="date"
            value={form.trade_date}
            onChange={(e) => setForm({ ...form, trade_date: e.target.value })}
          />
        </Field>
        {matchingAccounts.length > 1 ? (
          <Field label="Account" className="sm:col-span-3">
            <NativeSelect
              required
              value={form.account_id}
              onChange={(e) => setForm({ ...form, account_id: e.target.value })}
            >
              <option value="">Select account…</option>
              {matchingAccounts.map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {accountNameWithOwner(a.label, a.owner_pan)}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : (
          <div className="sm:col-span-3 self-center text-xs text-ink-muted">
            {selectedAccount && (
              <>
                Account:{" "}
                <span className="font-semibold text-ink">
                  {accountNameWithOwner(selectedAccount.label, selectedAccount.owner_pan)}
                </span>
              </>
            )}
          </div>
        )}
        <Button
          type="submit"
          variant="secondary"
          disabled={busy || holdings.length === 0 || !selectedAccount}
        >
          Save
        </Button>
      </div>
      <p className="text-xs text-ink-muted">
        A charge (for example, a scheme charge taken by cancelling units) removes units without
        recording a sale or a taxable gain, and keeps their cost on the remaining units.
      </p>
    </form>
  );
};
