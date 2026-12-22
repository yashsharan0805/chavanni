import { useEffect, useState } from "react";
import { Plus, Upload } from "lucide-react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { Money } from "../money/Money";

type BankAccount = components["schemas"]["BankAccountDto"];
const button = "inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] px-3 py-1.5 text-[13px] hover:border-[var(--cv-accent)]";

export function BankAccountsTab({
  selectedPan, privacy, refreshKey, onUpload, onAddSavings, onSelectInstrument,
}: {
  selectedPan?: string;
  privacy: boolean;
  refreshKey: unknown;
  onUpload: () => void;
  onAddSavings: (account?: BankAccount) => void;
  onSelectInstrument: (id: number) => void;
}) {
  const [view, setView] = useState<"Summary" | "Detailed">("Summary");
  const [loaded, setLoaded] = useState<{ pan?: string; accounts: BankAccount[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const query = selectedPan ? `?pan_id=${encodeURIComponent(selectedPan)}` : "";
    setError(null);
    apiJson<BankAccount[]>(`/api/bank-accounts${query}`, { signal: abort.signal })
      .then((accounts) => {
        if (!abort.signal.aborted) setLoaded({ pan: selectedPan, accounts });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setError(err.message);
      });
    return () => abort.abort();
  }, [selectedPan, refreshKey]);

  const accounts = loaded?.pan === selectedPan ? loaded?.accounts : undefined;

  return (
    <section aria-label="Bank accounts" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Bank account view">
          {(["Summary", "Detailed"] as const).map((mode) => (
            <button key={mode} type="button" className={`${button} ${view === mode ? "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold" : ""}`}
              aria-pressed={mode === view} onClick={() => setView(mode)}>
              {mode}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onUpload} className={button}>
            <Upload className="h-4 w-4" /> Upload FD summary
          </button>
          <button type="button" onClick={() => onAddSavings()} className={button}>
            <Plus className="h-4 w-4" /> Add savings transaction
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-[var(--cv-loss)]">{error}</p>}
      {!error && !accounts && <p role="status">Loading bank accounts…</p>}
      {accounts && ([
        ["fixed_deposit", "Fixed deposits", "No fixed deposits for this selection."],
        ["savings_account", "Savings accounts", "No savings transactions for this selection."],
      ] as const).map(([kind, heading, empty]) => {
        const rows = accounts.filter((account) => account.kind === kind);
        return (
          <section key={kind} aria-label={heading} className="space-y-2">
            <h2 className="text-[16px] font-semibold">{heading}</h2>
            {!rows.length && <p className="text-[13px] text-[var(--cv-ink-muted)]">{empty}</p>}
            <div className="grid gap-3 lg:grid-cols-2">
              {rows.map((account) => {
                const summary = account.tracking === "summary";
                return (
                  <article key={`${account.account_id}:${account.instrument_id}`}
                    className="min-w-0 space-y-2 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface-raised)] p-3 text-[13px]">
                    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0 break-words">
                        <h3 className="font-semibold">{account.name}</h3>
                        <p className="text-[var(--cv-ink-muted)]">
                          {!privacy && [account.account_label, account.owner_label, account.reference_masked].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <div>
                        <div className="font-semibold">
                          <Money value={account.balance} privacy={privacy} decimals={2} />
                        </div>
                        <p className="text-[var(--cv-ink-muted)]">
                          {summary ? "Bank balance as of " : "Ledger balance · last activity "}
                          {account.as_of ?? "—"}
                        </p>
                      </div>
                    </header>
                    {account.balance_incomplete && (
                      <p className="text-[var(--cv-ink-muted)]">Balance may be incomplete. Review the recorded activity.</p>
                    )}
                    {view === "Detailed" && (
                      <>
                        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {(summary ? [
                            ["Reported principal", account.reported_principal],
                            ["Projected maturity value", account.projected_maturity_value],
                          ] : [
                            [kind === "fixed_deposit" ? "Principal recorded" : "Deposits recorded", account.principal],
                            ["Interest credited", account.interest_credited],
                            ["Withdrawals recorded", account.withdrawals],
                          ]).map(([label, value]) => (
                            <div key={label}>
                              <dt className="text-[var(--cv-ink-muted)]">{label}</dt>
                              <dd><Money value={value} privacy={privacy} decimals={2} /></dd>
                            </div>
                          ))}
                          {account.rate_pct && <div><dt>Annual rate</dt><dd>{account.rate_pct}%</dd></div>}
                          {account.opening_date && <div><dt>Opened</dt><dd>{account.opening_date}</dd></div>}
                          {account.maturity_date && <div><dt>Maturity date</dt><dd>{account.maturity_date}</dd></div>}
                        </dl>
                        {summary && <p className="text-[var(--cv-ink-muted)]">Tracked by bank snapshots. Transaction history is unavailable.</p>}
                      </>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {view === "Detailed" && (
                        <button type="button" className={button} onClick={() => onSelectInstrument(account.instrument_id)}>
                          {summary ? "View snapshots" : "View transactions"}
                        </button>
                      )}
                      {kind === "savings_account" && account.owner_label && (
                        <button type="button" className={button} onClick={() => onAddSavings(account)}>Record transaction</button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </section>
  );
}
