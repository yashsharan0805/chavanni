import { KeyRound } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { formatIst, formatIstDate } from "../../lib/istDate";
import { Button, Card, Input } from "../ui";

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
          <Card className="p-5 space-y-3">
            <h2 className="text-lg font-semibold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-accent" />
              <span>Registered Passkeys</span>
            </h2>

            {launchMode === "start" && (
              <p className="text-sm text-ink-muted leading-relaxed">
                Passkeys are optional here, as Chavanni runs only on this computer. Your
                computer&apos;s account login and disk encryption are the local security boundary.
                Adding a passkey also creates a recovery key.
              </p>
            )}

            <div className="flex items-center gap-2">
              <Input
                type="text"
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                placeholder="Passkey label"
                className="flex-1"
              />
              <Button variant="primary" disabled={busy} onClick={handleRegisterExtraPasskey}>
                Register new passkey
              </Button>
            </div>

            <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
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
                      <td colSpan={4} className="text-center py-4 text-ink-muted">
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
                          <td className="font-mono-figure text-sm whitespace-nowrap">
                            {formatIstDate(pk.created_at)}
                          </td>
                          <td className="font-mono-figure text-sm whitespace-nowrap">
                            {pk.last_used_at ? formatIst(pk.last_used_at) : "—"}
                          </td>
                          <td>
                            {confirmPasskeyId === pk.id ? (
                              <span className="text-sm text-ink-muted">
                                Confirming…
                              </span>
                            ) : (
                              <Button
                                variant="danger-quiet"
                                size="sm"
                                aria-label={`Remove passkey ${pk.label}, created ${formatIst(pk.created_at, { seconds: true })}`}
                                onClick={() => setConfirmPasskeyId(pk.id)}
                              >
                                Remove
                              </Button>
                            )}
                          </td>
                        </tr>
                        {confirmPasskeyId === pk.id && (
                          <tr>
                            <td colSpan={4} className="bg-surface-sunken">
                              <div className="sticky left-3 flex max-w-[calc(100vw-92px)] flex-wrap items-center gap-2 text-sm lg:max-w-[calc(50vw-180px)]">
                                <span className="min-w-0 break-words text-ink-muted">
                                  Remove passkey &ldquo;{pk.label}&rdquo;? Also signs out every
                                  other device.
                                </span>
                                <Button
                                  variant="danger"
                                  size="sm"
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
                                >
                                  Remove
                                </Button>
                                <Button variant="ghost" size="sm" onClick={() => setConfirmPasskeyId(null)}>
                                  Cancel
                                </Button>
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
              <div className="pt-2 border-t border-rule space-y-2">
                <div>
                  <h3 className="text-base font-semibold text-ink">
                    Passkeys for other addresses
                  </h3>
                  <p className="text-sm text-ink-muted leading-relaxed mt-0.5">
                    Passkeys created on another address (such as{" "}
                    <code className="font-mono-code">localhost</code> or a server domain via{" "}
                    <code className="font-mono-code">chavanni web</code>) won&apos;t work at{" "}
                    <code className="font-mono-code text-ink">
                      {currentRpId || "this address"}
                    </code>{" "}
                    and are kept for that address.
                  </p>
                </div>
                <ul className="divide-y divide-rule border border-rule rounded-box bg-surface text-sm">
                  {otherAddressPasskeys.map((pk) => (
                    <li
                      key={pk.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <span className="font-semibold text-ink">{pk.label}</span>
                      <span className="font-mono-code text-xs text-ink-muted">
                        {pk.rp_id ?? "legacy (chavanni web)"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
  );
};
