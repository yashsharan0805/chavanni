import React from "react";
import type { components } from "../../api/schema";
import { beforeEpfTaxableStart } from "../../lib/eventEdit";
import {
  chosenAccountId,
  eventTypesForKind,
  manualAccountChoices,
} from "../../lib/manualAccounts";
import {
  instrumentNamePlaceholder,
  manualFieldPlan,
  showsInstrumentIdentifiers,
} from "../../lib/manualEntry";
import { panOptionLabel } from "../../lib/pan";
import { Button, Field, Input, NativeSelect } from "../ui";

type PanDto = components["schemas"]["PanDto"];
type AccountDto = components["schemas"]["AccountDto"];

export interface ManualFormState {
  pan: string;
  kind: string;
  name: string;
  ticker: string;
  isin: string;
  event_type: string;
  trade_date: string;
  quantity: string;
  price: string;
  amount: string;
  fees: string;
  employee_amount: string;
  employer_amount: string;
  taxable_corpus: string;
  account_id: string;
  account_external_id: string;
  fd_reference: string;
  fd_rate_pct: string;
  fd_maturity_date: string;
}

const sectionLegend =
  "text-xs font-semibold uppercase tracking-wide text-ink-muted mb-1";

export const ManualEventFields: React.FC<{
  pans: PanDto[];
  accounts?: AccountDto[];
  mForm: ManualFormState;
  setMForm: React.Dispatch<React.SetStateAction<ManualFormState>>;
  lockedDeposit?: boolean;
  customPanMode: boolean;
  setCustomPanMode: React.Dispatch<React.SetStateAction<boolean>>;
  computedAmount: number | null;
  privacy: boolean;
  searchSlot?: React.ReactNode;
  onKindChange: (nextKind: string) => void;
  kindInputRef?: React.RefObject<HTMLSelectElement | null>;
}> = ({
  pans,
  accounts = [],
  mForm,
  setMForm,
  lockedDeposit = false,
  customPanMode,
  setCustomPanMode,
  computedAmount,
  privacy,
  searchSlot,
  onKindChange,
  kindInputRef,
}) => {
  const choices = manualAccountChoices(accounts, mForm.pan, mForm.kind, mForm.isin);
  const plan = manualFieldPlan(mForm.kind, mForm.event_type);

  const handleEventTypeChange = (nextEvent: string) => {
    setMForm((prev) => ({
      ...prev,
      event_type: nextEvent,
      amount: "",
      employee_amount:
        prev.kind === "epf" && nextEvent === "CONTRIBUTION" ? prev.employee_amount : "",
      employer_amount:
        prev.kind === "epf" && nextEvent === "CONTRIBUTION" ? prev.employer_amount : "",
      taxable_corpus:
        prev.kind === "epf" && nextEvent === "OPENING_LOT" ? prev.taxable_corpus : "",
    }));
  };

  return (
    <>
      <fieldset className="min-w-0 space-y-2 border-0 p-0">
        <legend className={sectionLegend}>What are you adding?</legend>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Asset kind">
            <NativeSelect
              disabled={lockedDeposit}
              ref={kindInputRef}
              value={mForm.kind}
              onChange={(e) => onKindChange(e.target.value)}
            >
              <option value="equity">Indian Stock</option>
              <option value="etf">ETF</option>
              <option value="mutual_fund">Mutual Fund</option>
              <option value="sgb">SGB</option>
              <option value="epf">EPF</option>
              <option value="ppf">PPF</option>
              <option value="fixed_deposit">Fixed Deposit</option>
              <option value="savings_account">Savings Account</option>
              <option value="custom">Custom Asset</option>
            </NativeSelect>
          </Field>
          <Field label="Event type">
            <NativeSelect
              value={mForm.event_type}
              onChange={(e) => handleEventTypeChange(e.target.value)}
            >
              {eventTypesForKind(mForm.kind).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      </fieldset>

      <fieldset className="min-w-0 space-y-2 border-0 p-0">
        <legend className={sectionLegend}>Instrument</legend>
        {searchSlot}
        <Field label="Instrument name">
          <Input
            required
            readOnly={lockedDeposit}
            value={mForm.name}
            onChange={(e) => setMForm({ ...mForm, name: e.target.value })}
            placeholder={instrumentNamePlaceholder(mForm.kind)}
          />
        </Field>

        {mForm.kind === "fixed_deposit" && !lockedDeposit && (
          <>
            <Field label="FD account or receipt reference (optional)">
              <Input
                autoComplete="off"
                spellCheck={false}
                maxLength={128}
                value={mForm.fd_reference}
                onChange={(e) => setMForm({ ...mForm, fd_reference: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Annual rate % (optional)">
                <Input
                  inputMode="decimal"
                  maxLength={16}
                  placeholder="7.25"
                  value={mForm.fd_rate_pct}
                  onChange={(e) => setMForm({ ...mForm, fd_rate_pct: e.target.value })}
                />
              </Field>
              <Field label="Maturity (optional)">
                <Input
                  type="date"
                  value={mForm.fd_maturity_date}
                  onChange={(e) => setMForm({ ...mForm, fd_maturity_date: e.target.value })}
                />
              </Field>
            </div>
          </>
        )}

        {showsInstrumentIdentifiers(mForm.kind) && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="ISIN (optional)">
              <Input
                value={mForm.isin}
                onChange={(e) => {
                  const isin = e.target.value.toUpperCase();
                  setMForm((prev) => {
                    const next = { ...prev, isin };
                    if (!chosenAccountId(accounts, next)) next.account_id = "";
                    return next;
                  });
                }}
                placeholder="INE040A01034"
                mono
              />
            </Field>
            <Field label="Ticker (optional)">
              <Input
                value={mForm.ticker}
                onChange={(e) =>
                  setMForm({ ...mForm, ticker: e.target.value.toUpperCase() })
                }
                placeholder="HDFCBANK"
                mono
              />
            </Field>
          </div>
        )}
      </fieldset>

      <fieldset className="min-w-0 space-y-2 border-0 p-0">
        <legend className={sectionLegend}>Owner &amp; account</legend>
        <Field label="Owner PAN">
          {pans.length > 0 && !customPanMode ? (
            <NativeSelect
              disabled={lockedDeposit}
              value={mForm.pan}
              onChange={(e) => {
                if (e.target.value === "__custom__") {
                  setCustomPanMode(true);
                  setMForm({ ...mForm, pan: "" });
                } else {
                  setMForm({ ...mForm, pan: e.target.value });
                }
              }}
            >
              {pans.map((p) => (
                <option key={p.pan} value={p.pan}>
                  {panOptionLabel(p)}
                </option>
              ))}
              <option value="__custom__">Enter another PAN…</option>
            </NativeSelect>
          ) : (
            <div className="flex items-center gap-2">
              <Input
                required
                maxLength={10}
                value={mForm.pan}
                onChange={(e) => setMForm({ ...mForm, pan: e.target.value.toUpperCase() })}
                placeholder="ABCDE1234F"
                mono
                className="flex-1"
              />
              {pans.length > 0 && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    setCustomPanMode(false);
                    setMForm({ ...mForm, pan: pans[0].pan });
                  }}
                >
                  Use saved
                </Button>
              )}
            </div>
          )}
        </Field>

        {choices.length > 0 && (
          <Field label="Account">
            <NativeSelect
              disabled={lockedDeposit}
              value={chosenAccountId(accounts, mForm)}
              onChange={(e) => setMForm({ ...mForm, account_id: e.target.value })}
            >
              <option value="">Account by name, or a new one</option>
              {choices.map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {a.institution} · {a.external_id}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}

        {mForm.kind !== "nps" && !chosenAccountId(accounts, mForm) && (
          <Field label="Account name (optional)">
            <Input
              value={mForm.account_external_id}
              onChange={(e) => setMForm({ ...mForm, account_external_id: e.target.value })}
              placeholder="e.g. HOME-1; blank uses MANUAL-<last 4 of PAN>"
            />
          </Field>
        )}
      </fieldset>

      <fieldset className="min-w-0 space-y-2 border-0 p-0">
        <legend className={sectionLegend}>Transaction details</legend>

        {plan.mode === "units" && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Trade date">
                <Input
                  required
                  type="date"
                  value={mForm.trade_date}
                  onChange={(e) => setMForm({ ...mForm, trade_date: e.target.value })}
                />
              </Field>
              <Field label={plan.quantityLabel}>
                <Input
                  required
                  value={mForm.quantity}
                  onChange={(e) => setMForm({ ...mForm, quantity: e.target.value })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Field label="Price / NAV">
                <Input
                  required
                  value={mForm.price}
                  onChange={(e) => setMForm({ ...mForm, price: e.target.value })}
                  placeholder="1750.00"
                />
              </Field>
              <Field label={plan.amountLabel}>
                <Input
                  required={plan.amountRequired}
                  value={mForm.amount}
                  onChange={(e) => setMForm({ ...mForm, amount: e.target.value })}
                  placeholder={plan.amountPlaceholder}
                />
              </Field>
            </div>
          </>
        )}

        {plan.mode === "custom_valuation" && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Trade date">
                <Input
                  required
                  type="date"
                  value={mForm.trade_date}
                  onChange={(e) => setMForm({ ...mForm, trade_date: e.target.value })}
                />
              </Field>
              <Field label={plan.quantityLabel}>
                <Input
                  required
                  value={mForm.quantity}
                  onChange={(e) => setMForm({ ...mForm, quantity: e.target.value })}
                />
              </Field>
            </div>
            <Field label={plan.amountLabel}>
              <Input
                required={plan.amountRequired}
                value={mForm.amount}
                onChange={(e) => setMForm({ ...mForm, amount: e.target.value })}
                placeholder={plan.amountPlaceholder}
              />
            </Field>
          </>
        )}

        {plan.mode === "amount" && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Trade date">
              <Input
                required
                type="date"
                value={mForm.trade_date}
                onChange={(e) => setMForm({ ...mForm, trade_date: e.target.value })}
              />
            </Field>
            <Field label={plan.amountLabel}>
              <Input
                required={plan.amountRequired}
                value={mForm.amount}
                onChange={(e) => setMForm({ ...mForm, amount: e.target.value })}
                placeholder={plan.amountPlaceholder}
              />
            </Field>
          </div>
        )}

        {plan.showComputedTotal && !mForm.amount && computedAmount !== null && (
          <div className="text-xs text-ink-muted">
            Computed total:{" "}
            <span className="font-semibold font-mono-figure text-ink">
              {privacy
                ? "₹ •••••"
                : `₹${computedAmount.toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`}
            </span>
          </div>
        )}

        {mForm.kind === "epf" && mForm.event_type === "CONTRIBUTION" && (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Employee amount (₹)">
                <Input
                  value={mForm.employee_amount}
                  onChange={(e) =>
                    setMForm({ ...mForm, employee_amount: e.target.value })
                  }
                  placeholder="Optional"
                />
              </Field>
              <Field label="Employer amount (₹)">
                <Input
                  value={mForm.employer_amount}
                  onChange={(e) =>
                    setMForm({ ...mForm, employer_amount: e.target.value })
                  }
                  placeholder="Optional"
                />
              </Field>
            </div>
            <p className="text-xs text-ink-muted leading-snug">
              Employee + employer must add up to the total amount. If missing, the whole
              contribution counts as the employee&apos;s and the interest split is estimated.
            </p>
          </div>
        )}

        {mForm.kind === "epf" && mForm.event_type === "OPENING_LOT" && (
          <div className="space-y-1.5">
            <Field label="Part of this balance in the taxable account (₹)">
              <Input
                value={mForm.taxable_corpus}
                onChange={(e) =>
                  setMForm({ ...mForm, taxable_corpus: e.target.value })
                }
                placeholder="Optional; leave blank if unknown"
              />
            </Field>
            <p className="text-xs text-ink-muted leading-snug">
              {beforeEpfTaxableStart(mForm.trade_date)
                ? "An opening balance before 1 April 2021 is all non-taxable."
                : "Optional. The part of this opening balance already in the taxable account; leave blank if you don't know, and interest on it will be shown as unknown."}
            </p>
          </div>
        )}
      </fieldset>
    </>
  );
};
