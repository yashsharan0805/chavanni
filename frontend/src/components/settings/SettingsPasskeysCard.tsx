import { KeyRound } from "lucide-react";
import React from "react";
import type { components } from "../../api/schema";
import { formatIst, formatIstDate } from "../../lib/istDate";

type PasskeyDto = components["schemas"]["PasskeyDto"];

export const SettingsPasskeysCard: React.FC<{
  launchMode?: "start" | "web";
  currentRpId?: string | null;
  passkeys: PasskeyDto[];
  busy: boolean;
  passkeyLabel: string;
  setPasskeyLabel: React.Dispatch<React.SetStateAction<string>>;
  handleRegisterExtraPasskey: () => Promise<void>;
  confirmPasskeyId: number | null;
  setConfirmPasskeyId: React.Dispatch<React.SetStateAction<number | null>>;
  onDeletePasskey: (id: number) => Promise<number>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  launchMode = "web",
  currentRpId = null,
  passkeys,
  busy,
  passkeyLabel,
  setPasskeyLabel,
  handleRegisterExtraPasskey,
  confirmPasskeyId,
  setConfirmPasskeyId,
  onDeletePasskey,
  setErrMsg,
  setStatusMsg,
}) => {
  const matchingPasskeys = passkeys.filter((pk) => pk.matches_current_host !== false);
  const otherAddressPasskeys = passkeys.filter((pk) => pk.matches_current_host === false);

  return (
          <div className="cv-card p-5 space-y-3">
            <h2 className="text-[15px] font-semibold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-[var(--cv-accent)]" />
              <span>Registered Passkeys</span>
            </h2>

            {launchMode === "start" && (
              <p className="text-[12px] text-[var(--cv-ink-muted)] leading-relaxed">
                Passkeys are optional in local mode (
                <code className="font-mono-code text-[var(--cv-ink)]">chavanni start</code>). Your
                computer&apos;s account login and disk encryption are the local security boundary.
                Adding a passkey also creates a recovery key.
              </p>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                placeholder="Passkey label"
                className="flex-1 px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[13px]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleRegisterExtraPasskey}
                className="px-3.5 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[13px] font-semibold transition-colors"
              >
                Register new passkey
              </button>
            </div>

            <div className="border border-[var(--cv-rule)] rounded-[2px] overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th>Created</th>
                    <th>Last used</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {matchingPasskeys.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center py-4 text-[var(--cv-ink-muted)]">
                        {launchMode === "start"
                          ? "No passkeys registered for this address. Passkeys are optional and can be added above."
                          : "No passkeys registered yet. Register one above to sign in on this device."}
                      </td>
                    </tr>
                  ) : (
                    matchingPasskeys.map((pk) => (
                      <React.Fragment key={pk.id}>
                        <tr>
                          <td className="font-semibold">{pk.label}</td>
                          <td className="font-mono-code text-[12px] whitespace-nowrap">
                            {formatIstDate(pk.created_at)}
                          </td>
                          <td className="font-mono-code text-[12px] whitespace-nowrap">
                            {pk.last_used_at ? formatIst(pk.last_used_at) : "—"}
                          </td>
                          <td>
                            {confirmPasskeyId === pk.id ? (
                              <span className="text-[12px] text-[var(--cv-ink-muted)]">
                                Confirming…
                              </span>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Remove passkey ${pk.label}, created ${formatIst(pk.created_at, { seconds: true })}`}
                                onClick={() => setConfirmPasskeyId(pk.id)}
                                className="text-[12px] text-[var(--cv-loss)] hover:underline"
                              >
                                Remove
                              </button>
                            )}
                          </td>
                        </tr>
                        {confirmPasskeyId === pk.id && (
                          <tr>
                            <td colSpan={4} className="bg-[var(--cv-surface-sunken)]">
                              <div className="sticky left-3 flex max-w-[calc(100vw-92px)] flex-wrap items-center gap-2 text-[12px] lg:max-w-[calc(50vw-180px)]">
                                <span className="min-w-0 break-words text-[var(--cv-ink-muted)]">
                                  Remove passkey &ldquo;{pk.label}&rdquo;? Also signs out every
                                  other device.
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Remove passkey ${pk.label}, created ${formatIst(pk.created_at, { seconds: true })}`}
                                  onClick={async () => {
                                    setErrMsg(null);
                                    try {
                                      const n = await onDeletePasskey(pk.id);
                                      setConfirmPasskeyId(null);
                                      setStatusMsg(
                                        n === 0
                                          ? "Passkey removed."
                                          : `Passkey removed. ${n} other session${n === 1 ? " was" : "s were"} signed out.`
                                      );
                                    } catch (err) {
                                      setErrMsg(
                                        err instanceof Error
                                          ? err.message
                                          : "Failed to remove passkey"
                                      );
                                    }
                                  }}
                                  className="px-2 py-0.5 rounded-[2px] bg-[var(--cv-loss)] text-white font-semibold"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmPasskeyId(null)}
                                  className="px-1.5 py-0.5 rounded-[2px] border border-[var(--cv-rule)]"
                                >
                                  Cancel
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {otherAddressPasskeys.length > 0 && (
              <div className="pt-2 border-t border-[var(--cv-rule)] space-y-2">
                <div>
                  <h3 className="text-[13px] font-semibold text-[var(--cv-ink)]">
                    Passkeys for other addresses
                  </h3>
                  <p className="text-[12px] text-[var(--cv-ink-muted)] leading-relaxed mt-0.5">
                    Passkeys created on another address (such as{" "}
                    <code className="font-mono-code">localhost</code> or a server domain via{" "}
                    <code className="font-mono-code">chavanni web</code>) won&apos;t work at{" "}
                    <code className="font-mono-code text-[var(--cv-ink)]">
                      {currentRpId || "this address"}
                    </code>{" "}
                    and are kept for that address.
                  </p>
                </div>
                <ul className="divide-y divide-[var(--cv-rule)] border border-[var(--cv-rule)] rounded-[2px] bg-[var(--cv-surface)] text-[12px]">
                  {otherAddressPasskeys.map((pk) => (
                    <li
                      key={pk.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <span className="font-semibold text-[var(--cv-ink)]">{pk.label}</span>
                      <span className="font-mono-code text-[11px] text-[var(--cv-ink-muted)]">
                        {pk.rp_id ?? "legacy (chavanni web)"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
  );
};
