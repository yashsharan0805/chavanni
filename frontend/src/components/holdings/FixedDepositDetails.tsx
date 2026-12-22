import React, { useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { Money } from "../money/Money";

type Deposit = components["schemas"]["FixedDepositDto"];
type Change = components["schemas"]["FixedDepositChangeResponse"];

const input = "mt-1 w-full rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] px-2 py-1.5";
const button = "rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] px-2.5 py-1.5 font-semibold";

export function FixedDepositDetails({
  deposit, instrumentId, privacy, canAdd, onAdd, onChanged,
}: {
  deposit: Deposit;
  instrumentId: number;
  privacy: boolean;
  canAdd: boolean;
  onAdd: () => void;
  onChanged: (instrumentId: number) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [reference, setReference] = useState("");
  const [clearReference, setClearReference] = useState(false);
  const [rate, setRate] = useState("");
  const [maturity, setMaturity] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const summary = deposit.tracking === "summary";

  function startEditing() {
    setEditing(true);
    setReference("");
    setClearReference(false);
    setRate(deposit.rate_pct ?? "");
    setMaturity(deposit.maturity_date ?? "");
    setError("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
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
        `/api/fixed-deposits/${instrumentId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(details),
        },
      );
      await onChanged(response.instrument_id);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the fixed deposit.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`Fixed deposit details · ${deposit.account_label}`}
      className="space-y-3 rounded-[2px] border border-[var(--cv-rule)] p-3">
      <header>
        <h3 className="font-semibold">Fixed deposit details</h3>
        <p className="text-[var(--cv-ink-muted)]">
          {deposit.account_label}
          {deposit.reference_masked && !privacy && ` · FD ${deposit.reference_masked}`}
        </p>
      </header>
      {summary && (
        <p className="text-[var(--cv-ink-muted)]">Bank snapshot as of {deposit.as_of}. Historical cash movements are unavailable.</p>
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
            <dt className="text-[var(--cv-ink-muted)]">{label}</dt>
            <dd><Money value={value} privacy={privacy} decimals={2} /></dd>
          </div>
        ))}
        <div><dt className="text-[var(--cv-ink-muted)]">Annual interest rate</dt>
          <dd>{deposit.rate_pct ? `${deposit.rate_pct}%` : "—"}</dd></div>
        {deposit.opening_date && <div><dt className="text-[var(--cv-ink-muted)]">Opening date</dt>
          <dd>{deposit.opening_date}</dd></div>}
        <div><dt className="text-[var(--cv-ink-muted)]">Maturity date</dt>
          <dd>{deposit.maturity_date ?? "—"}</dd></div>
      </dl>

      {!editing && !summary && (
        <div className="flex flex-wrap gap-2">
          {canAdd && <button type="button" className={button} onClick={onAdd}>Record FD transaction</button>}
          <button type="button" className={button} onClick={startEditing}>Edit FD details</button>
        </div>
      )}
      {editing && (
        <form onSubmit={submit} className="space-y-2 border-t border-[var(--cv-rule)] pt-2">
          <h4 className="font-semibold">Edit FD details</h4>
          <label className="block">
            {deposit.reference_masked ? "New FD account or receipt reference" : "FD account or receipt reference (optional)"}
            <input className={input} value={reference} maxLength={128} autoComplete="off" spellCheck={false}
              disabled={clearReference}
              onChange={(event) => setReference(event.target.value)} />
          </label>
          {deposit.reference_masked && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={clearReference} onChange={(event) => {
                setReference("");
                setClearReference(event.target.checked);
              }} />
              Clear the saved reference
            </label>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label>Annual rate % (optional)
              <input className={input} value={rate} maxLength={16} inputMode="decimal"
                onChange={(event) => setRate(event.target.value)} />
            </label>
            <label>Maturity (optional)
              <input className={input} type="date" value={maturity}
                onChange={(event) => setMaturity(event.target.value)} />
            </label>
          </div>
          {error && <p role="alert" className="text-[var(--cv-danger)]">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={button} disabled={busy}>
              Save FD details
            </button>
            <button type="button" className={button} disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
