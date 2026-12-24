import React, { useEffect, useState } from "react";
import { apiJson } from "../../lib/api";
import { Button, Field, Input, NativeSelect } from "../ui";
import { todayIstDate, type NpsHolding } from "./npsShared";

export interface NpsNavFormProps {
  holdings: NpsHolding[];
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

export const NpsNavForm: React.FC<NpsNavFormProps> = ({ holdings, onSaved, onError }) => {
  const [form, setForm] = useState({
    instrument_id: "",
    as_of: todayIstDate(),
    price: "",
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!form.instrument_id && holdings.length > 0) {
      setForm((prev) => ({ ...prev, instrument_id: String(holdings[0].instrument_id) }));
    }
  }, [holdings, form.instrument_id]);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!form.instrument_id) return;
        setBusy(true);
        try {
          await apiJson(`/api/nps/schemes/${form.instrument_id}/nav`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ as_of: form.as_of, price: form.price }),
          });
          await onSaved("NAV saved.");
          setForm((prev) => ({ ...prev, price: "" }));
        } catch (err) {
          onError(err instanceof Error ? err.message : "Could not save NAV");
        } finally {
          setBusy(false);
        }
      }}
      className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end"
    >
      <Field label="Scheme" className="sm:col-span-2">
        <NativeSelect
          required
          value={form.instrument_id}
          onChange={(e) => setForm({ ...form, instrument_id: e.target.value })}
        >
          <option value="">Select scheme…</option>
          {holdings.map((h) => (
            <option key={h.instrument_id} value={h.instrument_id}>
              {h.name} ({h.nps_details?.scheme_code})
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="NAV date">
        <Input
          required
          type="date"
          value={form.as_of}
          onChange={(e) => setForm({ ...form, as_of: e.target.value })}
        />
      </Field>
      <div className="flex min-w-0 gap-2 items-end">
        <Field label="NAV (₹)" className="flex-1 min-w-0">
          <Input
            required
            inputMode="decimal"
            value={form.price}
            onChange={(e) => setForm({ ...form, price: e.target.value })}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || holdings.length === 0}>
          Save
        </Button>
      </div>
      <p className="text-xs text-ink-muted sm:col-span-4">
        Use this form for a NAV you have typed in by hand. The automatic Protean CRA download is off
        until you switch it on above.
      </p>
    </form>
  );
};
