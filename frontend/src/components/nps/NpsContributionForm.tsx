import React, { useEffect, useMemo, useState } from "react";
import { apiJson } from "../../lib/api";
import { accountNameWithOwner } from "../../lib/pan";
import { makeSaveKey } from "../../lib/saveKey";
import { Button, Field, Input, Select } from "../ui";
import { todayIstDate, type NpsAccount } from "./npsShared";

export interface NpsContributionFormProps {
  accounts: NpsAccount[];
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

const emptyContribution = () => ({
  account_id: "",
  scheme_code: "",
  pension_fund_manager: "",
  asset_class: "",
  name: "",
  trade_date: todayIstDate(),
  quantity: "",
  price: "",
  amount: "",
  fees: "0",
  employee_amount: "",
  employer_amount: "",
  voluntary_amount: "",
});

const assetClassOptions = [
  { value: "", label: "Unknown" },
  { value: "E", label: "E · Equity" },
  { value: "C", label: "C · Corporate debt" },
  { value: "G", label: "G · Govt bonds" },
  { value: "A", label: "A · Alternative" },
];

export const NpsContributionForm: React.FC<NpsContributionFormProps> = ({
  accounts,
  onSaved,
  onError,
}) => {
  const [form, setForm] = useState(emptyContribution);
  const [busy, setBusy] = useState(false);
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  const selected = useMemo(
    () => accounts.find((a) => String(a.id) === form.account_id),
    [accounts, form.account_id]
  );
  useEffect(() => {
    if (!form.account_id && accounts.length > 0) {
      setForm((prev) => ({ ...prev, account_id: String(accounts[0].id) }));
    }
  }, [accounts, form.account_id]);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!selected) return;
        const amt =
          form.amount.trim() ||
          (Number(form.quantity || "0") * Number(form.price || "0")).toFixed(2);
        const payload: Record<string, string> = {
          pan: selected.owner_pan,
          account_id: String(selected.id),
          scheme_code: form.scheme_code,
          pension_fund_manager: form.pension_fund_manager,
          asset_class: form.asset_class,
          trade_date: form.trade_date,
          quantity: form.quantity,
          price: form.price,
          amount: amt,
          fees: form.fees || "0",
          save_key: saveKey,
        };
        if (form.name.trim()) payload.name = form.name.trim();
        for (const key of ["employee_amount", "employer_amount", "voluntary_amount"] as const) {
          if (form[key].trim()) payload[key] = form[key].trim();
        }
        setBusy(true);
        try {
          await apiJson("/api/nps/contributions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          await onSaved("Contribution recorded as a purchase with units.");
          setSaveKey(makeSaveKey());
          setForm((prev) => ({
            ...emptyContribution(),
            account_id: prev.account_id,
            scheme_code: prev.scheme_code,
            pension_fund_manager: prev.pension_fund_manager,
            asset_class: prev.asset_class,
          }));
        } catch (err) {
          onError(err instanceof Error ? err.message : "Could not record contribution");
        } finally {
          setBusy(false);
        }
      }}
      className="space-y-2"
    >
      {accounts.length === 0 && (
        <p className="text-sm text-warning">Add an NPS account first.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <Field label="NPS account">
          <Select
            label="NPS account"
            value={form.account_id}
            onValueChange={(v) => setForm({ ...form, account_id: v })}
            options={accounts.map((a) => ({
              value: String(a.id),
              label: accountNameWithOwner(a.label, a.owner_pan),
            }))}
          />
        </Field>
        <Field label="Scheme code">
          <Input
            mono
            required
            value={form.scheme_code}
            onChange={(e) => setForm({ ...form, scheme_code: e.target.value.toUpperCase() })}
            placeholder="e.g. SM001003"
          />
        </Field>
        <Field label="Pension fund manager">
          <Input
            required
            value={form.pension_fund_manager}
            onChange={(e) => setForm({ ...form, pension_fund_manager: e.target.value })}
            placeholder="e.g. SBI Pension Funds"
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <Field label="Asset class">
          <Select
            label="Asset class"
            value={form.asset_class}
            onValueChange={(v) => setForm({ ...form, asset_class: v })}
            options={assetClassOptions}
          />
        </Field>
        <Field label="Scheme name (optional)">
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Built from manager, class and tier"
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
        <Field label="Units">
          <Input
            required
            inputMode="decimal"
            value={form.quantity}
            onChange={(e) => setForm({ ...form, quantity: e.target.value })}
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <Field label="NAV per unit">
          <Input
            required
            inputMode="decimal"
            value={form.price}
            onChange={(e) => setForm({ ...form, price: e.target.value })}
          />
        </Field>
        <Field label="Total amount (₹, optional)">
          <Input
            inputMode="decimal"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            placeholder="Units × NAV"
          />
        </Field>
        <Field label="Employee share (₹)">
          <Input
            inputMode="decimal"
            value={form.employee_amount}
            onChange={(e) => setForm({ ...form, employee_amount: e.target.value })}
            placeholder="Optional"
          />
        </Field>
        <Field label="Employer share (₹)">
          <Input
            inputMode="decimal"
            value={form.employer_amount}
            onChange={(e) => setForm({ ...form, employer_amount: e.target.value })}
            placeholder="Optional"
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
        <Field
          label="Voluntary share (₹)"
          description="If any share is entered, employee, employer and voluntary must add up to the total."
          className="sm:col-span-2"
        >
          <Input
            inputMode="decimal"
            value={form.voluntary_amount}
            onChange={(e) => setForm({ ...form, voluntary_amount: e.target.value })}
            placeholder="Optional"
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          disabled={busy || accounts.length === 0}
          className="sm:col-span-2"
        >
          Record NPS contribution
        </Button>
      </div>
    </form>
  );
};
