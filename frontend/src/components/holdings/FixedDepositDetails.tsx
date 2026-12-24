import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { Money } from "../money/Money";
import { Button, Checkbox, Field, Input } from "../ui";

type Deposit = components["schemas"]["FixedDepositDto"];
type Event = components["schemas"]["RecentEventDto"];
type Change = components["schemas"]["FixedDepositChangeResponse"];

export function FixedDepositDetails({
  deposit, instrumentId, name, events, privacy, canAdd, onAdd, onChanged,
}: {
  deposit: Deposit;
  instrumentId: number;
  name: string;
  events: Event[];
  privacy: boolean;
  canAdd: boolean;
  onAdd: () => void;
  onChanged: (instrumentId: number) => Promise<void>;
}) {
  const [mode, setMode] = useState<"details" | "split" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reference, setReference] = useState("");
  const [clearReference, setClearReference] = useState(false);
  const [rate, setRate] = useState("");
  const [maturity, setMaturity] = useState("");
  const [newName, setNewName] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [reviewed, setReviewed] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isSplit = mode === "split";
  const summary = deposit.tracking === "summary";
  const selectedIds = new Set(selected);
  const reviewedIds = new Set(reviewed);

  function start(next: "details" | "split") {
    setMode(next);
    setReviewing(false);
    setReference("");
    setClearReference(false);
    setRate(next === "details" ? deposit.rate_pct ?? "" : "");
    setMaturity(next === "details" ? deposit.maturity_date ?? "" : "");
    setNewName(name);
    setSelected([]);
    setReviewed(deposit.event_ids);
    setError("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (isSplit && !reviewing) {
      setReviewing(true);
      return;
    }
    setBusy(true);
    setError("");
    const details = {
      account_id: deposit.account_id,
      rate_pct: rate.trim() || null,
      maturity_date: maturity || null,
      ...(reference.trim() ? { reference } : clearReference ? { reference: null } : {}),
    };
    try {
      const response = await apiJson<Change>(
        `/api/fixed-deposits/${instrumentId}${isSplit ? "/split" : ""}`,
        {
          method: isSplit ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isSplit ? {
            ...details, name: newName, event_ids: selected, reviewed_event_ids: reviewed,
          } : details),
        },
      );
      setMode(null);
      await onChanged(response.instrument_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the fixed deposit.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`Fixed deposit details · ${deposit.account_label}`}
      className="space-y-3 rounded-box border border-rule p-3">
      <header>
        <h3 className="font-semibold">Fixed deposit details</h3>
        <p className="text-ink-muted">
          {deposit.account_label}
          {deposit.reference_masked && !privacy && ` · FD ${deposit.reference_masked}`}
        </p>
      </header>
      {summary && (
        <p className="text-ink-muted">Bank snapshot as of {deposit.as_of}. Historical cash movements are unavailable.</p>
      )}
      <dl className="grid grid-cols-2 gap-x-2 gap-y-2">
        {(summary ? [
          ["Bank-reported balance", deposit.balance],
          ["Reported principal", deposit.reported_principal],
          ["Projected maturity value", deposit.projected_maturity_value],
        ] : [
          ["Principal recorded", deposit.principal],
          ["Interest credited", deposit.interest_credited],
          ["Withdrawals recorded", deposit.withdrawals],
          ["Current balance", deposit.balance],
        ]).map(([label, value]) => (
          <div key={label}>
            <dt className="text-ink-muted">{label}</dt>
            <dd><Money value={value} privacy={privacy} decimals={2} /></dd>
          </div>
        ))}
        <div><dt className="text-ink-muted">Annual interest rate</dt>
          <dd>{deposit.rate_pct ? `${deposit.rate_pct}%` : "—"}</dd></div>
        {deposit.opening_date && <div><dt className="text-ink-muted">Opening date</dt>
          <dd>{deposit.opening_date}</dd></div>}
        <div><dt className="text-ink-muted">Maturity date</dt>
          <dd>{deposit.maturity_date ?? "—"}</dd></div>
      </dl>

      {!mode && !summary && (
        <div className="flex flex-wrap gap-2">
          {canAdd && <Button size="sm" onClick={onAdd}>Record FD transaction</Button>}
          <Button size="sm" onClick={() => start("details")}>Edit FD details</Button>
          {deposit.event_ids.length > 1 && (
            <Button size="sm" onClick={() => start("split")}>Assign transactions</Button>
          )}
        </div>
      )}
      {mode && (
        <form onSubmit={submit} className="space-y-2 border-t border-rule pt-2">
          <h4 className="font-semibold">{isSplit ? "Split into a separate deposit" : "Edit FD details"}</h4>
          {isSplit && (
            <Field label="New deposit name">
              <Input required maxLength={100} value={newName} readOnly={reviewing}
                onChange={(event) => setNewName(event.target.value)} />
            </Field>
          )}
          <Field label={deposit.reference_masked && !isSplit ? "New FD account or receipt reference" : "FD account or receipt reference (optional)"}>
            <Input value={reference} maxLength={128} autoComplete="off" spellCheck={false}
              readOnly={reviewing} disabled={clearReference}
              onChange={(event) => setReference(event.target.value)} />
          </Field>
          {!isSplit && deposit.reference_masked && (
            <Checkbox
              label="Clear the saved reference"
              checked={clearReference}
              onCheckedChange={(checked) => {
                setReference("");
                setClearReference(checked);
              }}
            />
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Annual rate % (optional)">
              <Input value={rate} maxLength={16} inputMode="decimal" readOnly={reviewing}
                onChange={(event) => setRate(event.target.value)} />
            </Field>
            <Field label="Maturity (optional)">
              <Input type="date" value={maturity} readOnly={reviewing}
                onChange={(event) => setMaturity(event.target.value)} />
            </Field>
          </div>
          {isSplit && (
            <fieldset className="space-y-2">
              <legend className="font-semibold">Transactions for {newName || "the new deposit"}</legend>
              <p>Selected transactions move to the new deposit. All others stay here.</p>
              <div className="max-h-64 divide-y divide-rule overflow-y-auto">
                {events.filter((row) => reviewedIds.has(row.id)).map((row) => (
                  <Checkbox key={row.id} className="py-1.5"
                    checked={selectedIds.has(row.id)} disabled={reviewing || busy}
                    label={<span>{row.trade_date} · {row.event_type} · <Money value={row.amount} privacy={privacy} decimals={2} /></span>}
                    onCheckedChange={(checked) => setSelected((previous) => checked
                      ? [...previous, row.id] : previous.filter((id) => id !== row.id))} />
                ))}
              </div>
              {reviewing && (
                <p role="status">{selected.length} move to the new deposit. {reviewed.length - selected.length} stay in this deposit.</p>
              )}
            </fieldset>
          )}
          {error && <p role="alert" className="text-error">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary"
              disabled={busy || (isSplit && (!selected.length || selected.length === reviewed.length))}>
              {isSplit ? reviewing ? "Confirm split" : "Review split" : "Save FD details"}
            </Button>
            {reviewing && (
              <Button type="button" size="sm" disabled={busy} onClick={() => {
                setReviewing(false);
                setError("");
              }}>Change assignment</Button>
            )}
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
