import React, { useEffect, useMemo, useState } from "react";
import { apiJson, ApiError, type Shortfall } from "../../lib/api";
import { accountNameWithOwner } from "../../lib/pan";
import { makeSaveKey } from "../../lib/saveKey";
import { ShortfallNotice } from "../common/ShortfallNotice";
import { Button, Field, Input, Select, NativeSelect } from "../ui";
import {
  accountsForHolding,
  todayIstDate,
  type NpsAccount,
  type NpsHolding,
} from "./npsShared";

export interface NpsSchemeChangeFormProps {
  accounts: NpsAccount[];
  holdings: NpsHolding[];
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

const formatUnits = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return "";
  const text = value.toFixed(6);
  return text.replace(/\.?0+$/, "");
};

export const NpsSchemeChangeForm: React.FC<NpsSchemeChangeFormProps> = ({
  accounts,
  holdings,
  onSaved,
  onError,
}) => {
  const [form, setForm] = useState({
    account_id: "",
    from_instrument_id: "",
    trade_date: todayIstDate(),
    units_out: "",
    units_in: "",
    to_scheme_code: "",
    to_pension_fund_manager: "",
    to_asset_class: "",
    to_tier: "I",
    to_name: "",
  });
  const [unitsInTouched, setUnitsInTouched] = useState(false);
  const [navs, setNavs] = useState<{ out: string; in: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveKey, setSaveKey] = useState(() => makeSaveKey());
  const [shortfall, setShortfall] = useState<{
    shortfalls: Shortfall[];
    message: string;
  } | null>(null);
  const fromHolding = useMemo(
    () => holdings.find((h) => String(h.instrument_id) === form.from_instrument_id),
    [holdings, form.from_instrument_id]
  );
  const sourceTier = fromHolding?.nps_details?.tier || "I";
  const account = useMemo(
    () => accounts.find((a) => String(a.id) === form.account_id),
    [accounts, form.account_id]
  );
  const toHolding = useMemo(() => {
    const code = form.to_scheme_code.trim().toUpperCase();
    if (!code) return undefined;
    return holdings.find(
      (h) =>
        String(h.nps_details?.scheme_code || h.ticker || "").toUpperCase() === code &&
        (h.nps_details?.tier || "I") === form.to_tier
    );
  }, [holdings, form.to_scheme_code, form.to_tier]);
  const accountOptions = useMemo(() => {
    const matching = accountsForHolding(accounts, fromHolding);
    if (!fromHolding) return accounts;
    if (matching.length === 0) return accounts;
    return accounts.filter(
      (a) => matching.some((m) => m.id === a.id) || a.owner_pan === account?.owner_pan
    );
  }, [accounts, fromHolding, account]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const code = form.to_scheme_code.trim().toUpperCase();
      if (!fromHolding || !code || !form.trade_date) {
        if (!cancelled) setNavs(null);
        return;
      }
      const onDate = (h: NpsHolding | undefined): string | null =>
        h && h.price_date === form.trade_date && h.latest_price ? h.latest_price : null;
      const directOut = onDate(fromHolding);
      const directIn = onDate(toHolding);
      if (directOut && directIn) {
        setNavs({ out: directOut, in: directIn });
        return;
      }
      try {
        const [out, inbound] = await Promise.all([
          directOut
            ? Promise.resolve({ price: directOut })
            : apiJson<{ price: string }>(
                `/api/nps/schemes/${fromHolding.instrument_id}/nav?as_of=${encodeURIComponent(form.trade_date)}`
              ),
          directIn
            ? Promise.resolve({ price: directIn })
            : toHolding
              ? apiJson<{ price: string }>(
                  `/api/nps/schemes/${toHolding.instrument_id}/nav?as_of=${encodeURIComponent(form.trade_date)}`
                )
              : apiJson<{ price: string }>(
                  `/api/nps/nav?scheme_code=${encodeURIComponent(code)}&tier=${encodeURIComponent(form.to_tier)}&as_of=${encodeURIComponent(form.trade_date)}`
                ),
        ]);
        if (!cancelled) setNavs({ out: out.price, in: inbound.price });
      } catch {
        if (!cancelled) setNavs(null);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [fromHolding, toHolding, form.trade_date, form.to_scheme_code, form.to_tier]);

  useEffect(() => {
    if (unitsInTouched || !navs) return;
    const outNum = Number(form.units_out);
    const navOut = Number(navs.out);
    const navIn = Number(navs.in);
    if (!(outNum > 0) || !(navOut > 0) || !(navIn > 0)) return;
    const arriving = formatUnits((outNum * navOut) / navIn);
    if (arriving) setForm((prev) => ({ ...prev, units_in: arriving }));
  }, [navs, form.units_out, unitsInTouched]);

  const submit = async (confirmShortfall: boolean) => {
    if (!account) return;
    setBusy(true);
    try {
      await apiJson("/api/nps/scheme-changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pan: account.owner_pan,
          account_id: String(account.id),
          from_instrument_id: Number(form.from_instrument_id),
          trade_date: form.trade_date,
          units_out: form.units_out,
          units_in: form.units_in,
          to_scheme_code: form.to_scheme_code,
          to_pension_fund_manager: form.to_pension_fund_manager,
          to_asset_class: form.to_asset_class,
          to_tier: form.to_tier,
          save_key: saveKey,
          ...(form.to_name.trim() ? { to_name: form.to_name.trim() } : {}),
          ...(confirmShortfall ? { confirm_shortfall: true } : {}),
        }),
      });
      setShortfall(null);
      setSaveKey(makeSaveKey());
      await onSaved(
        "Scheme change recorded as a move between schemes; cost and purchase dates carry through. It is not a taxable sale."
      );
      setForm((prev) => ({
        ...prev,
        from_instrument_id: "",
        units_out: "",
        units_in: "",
        to_scheme_code: "",
        to_pension_fund_manager: "",
        to_asset_class: "",
        to_name: "",
      }));
      setNavs(null);
      setUnitsInTouched(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.shortfalls.length > 0) {
        setShortfall({ shortfalls: err.shortfalls, message: err.message });
      } else {
        onError(err instanceof Error ? err.message : "Could not record scheme change");
      }
    } finally {
      setBusy(false);
    }
  };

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
          Record a contribution first; a scheme change moves existing units and carries their cost.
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
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <Field label="From scheme">
          <NativeSelect
            required
            value={form.from_instrument_id}
            onChange={(e) => {
              const inst = e.target.value;
              const h = holdings.find((x) => String(x.instrument_id) === inst);
              const matching = accountsForHolding(accounts, h);
              setForm({
                ...form,
                from_instrument_id: inst,
                account_id: matching[0] ? String(matching[0].id) : form.account_id,
                to_tier: h?.nps_details?.tier || "I",
                units_in: "",
              });
              setUnitsInTouched(false);
              setNavs(null);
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
        <Field label="NPS account">
          <NativeSelect
            required
            value={form.account_id}
            onChange={(e) => setForm({ ...form, account_id: e.target.value })}
          >
            <option value="">Select account…</option>
            {accountOptions.map((a) => (
              <option key={a.id} value={a.id}>
                {accountNameWithOwner(a.label, a.owner_pan)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Units leaving">
          <Input
            required
            inputMode="decimal"
            value={form.units_out}
            onChange={(e) => {
              setForm({ ...form, units_out: e.target.value });
              setUnitsInTouched(false);
            }}
          />
        </Field>
        <Field label="Date">
          <Input
            required
            type="date"
            value={form.trade_date}
            onChange={(e) => {
              setForm({ ...form, trade_date: e.target.value, units_in: "" });
              setUnitsInTouched(false);
              setNavs(null);
            }}
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <Field label="To scheme code">
          <Input
            mono
            required
            value={form.to_scheme_code}
            onChange={(e) => {
              setForm({ ...form, to_scheme_code: e.target.value.toUpperCase(), units_in: "" });
              setUnitsInTouched(false);
              setNavs(null);
            }}
          />
        </Field>
        <Field label="To pension fund manager">
          <Input
            required
            value={form.to_pension_fund_manager}
            onChange={(e) => setForm({ ...form, to_pension_fund_manager: e.target.value })}
          />
        </Field>
        <Field label="To asset class">
          <Select
            label="To asset class"
            value={form.to_asset_class}
            onValueChange={(v) => setForm({ ...form, to_asset_class: v })}
            options={[
              { value: "", label: "Unknown" },
              { value: "E", label: "E · Equity" },
              { value: "C", label: "C · Corporate debt" },
              { value: "G", label: "G · Govt bonds" },
              { value: "A", label: "A · Alternative" },
            ]}
          />
        </Field>
        <Field label="To tier">
          <Select
            label="To tier"
            value={form.to_tier}
            onValueChange={(v) => {
              setForm({ ...form, to_tier: v, units_in: "" });
              setUnitsInTouched(false);
              setNavs(null);
            }}
            options={[
              { value: "I", label: "Tier I (locked)" },
              ...(sourceTier !== "I" ? [{ value: "II", label: "Tier II" }] : []),
            ]}
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
        <Field label="Units arriving">
          <Input
            required
            inputMode="decimal"
            value={form.units_in}
            onChange={(e) => {
              setForm({ ...form, units_in: e.target.value });
              setUnitsInTouched(true);
            }}
          />
        </Field>
        <Field label="To scheme name (optional)">
          <Input
            value={form.to_name}
            onChange={(e) => setForm({ ...form, to_name: e.target.value })}
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          disabled={busy || holdings.length === 0}
          className="sm:col-span-2"
        >
          Move units to the new scheme
        </Button>
      </div>
      <p className="text-xs text-ink-muted">
        {navs ? (
          <>
            Both NAVs for this date are known: units arriving are filled as units × NAV out ÷ NAV
            in. Use the figure on your statement if it differs; the statement&apos;s figure is
            better.
          </>
        ) : (
          <>
            Enter the units that arrived from your statement (both NAVs for this date are not
            known). A scheme change carries cost and purchase dates through the matched rows and is
            never recorded as a sale. Only Tier II to Tier I and moves within a tier are allowed.
          </>
        )}
      </p>
    </form>
  );
};
