import React from "react";

export const SettingsSecretsCard: React.FC<{
  secretNames: string[];
  secretName: string;
  setSecretName: React.Dispatch<React.SetStateAction<string>>;
  secretVal: string;
  setSecretVal: React.Dispatch<React.SetStateAction<string>>;
  onSaveSecret: (name: string, value: string) => Promise<void>;
  onDeleteSecret: (name: string) => Promise<void>;
  confirmSecretName: string | null;
  setConfirmSecretName: React.Dispatch<React.SetStateAction<string | null>>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  secretNames,
  secretName,
  setSecretName,
  secretVal,
  setSecretVal,
  onSaveSecret,
  onDeleteSecret,
  confirmSecretName,
  setConfirmSecretName,
  setErrMsg,
  setStatusMsg,
}) => (
          <div className="cv-card p-5 space-y-3">
            <h2 className="text-[15px] font-semibold">
              Encrypted Secrets &amp; CAS PDF Passwords
            </h2>
            <p className="text-[12px] text-[var(--cv-ink-muted)]">
              Secrets prefixed with <span className="font-mono-code">cas_password</span> are tried
              automatically when uploading password-protected CAMS/KFintech/MFCentral/NSDL/CDSL CAS PDFs.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrMsg(null);
                try {
                  await onSaveSecret(secretName, secretVal);
                  setSecretVal("");
                  setStatusMsg(`Encrypted secret '${secretName}' saved.`);
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : "Failed to save secret");
                }
              }}
              className="space-y-2"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  required
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="cas_password_aarav"
                  className="px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] font-mono-code text-[13px]"
                />
                <input
                  required
                  type="password"
                  value={secretVal}
                  onChange={(e) => setSecretVal(e.target.value)}
                  placeholder="Secret / CAS password"
                  className="px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[13px]"
                />
              </div>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[13px] font-semibold hover:border-[var(--cv-accent)]"
              >
                Save encrypted secret
              </button>
            </form>

            <div className="border border-[var(--cv-rule)] rounded-[2px] overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Secret name</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {secretNames.length === 0 ? (
                    <tr>
                      <td colSpan={2} className="text-center py-4 text-[var(--cv-ink-muted)]">
                        No encrypted secrets stored.
                      </td>
                    </tr>
                  ) : (
                    secretNames.map((n) => (
                      <tr key={n}>
                        <td className="font-mono-code font-semibold">{n}</td>
                        <td>
                          {confirmSecretName === n ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px]">
                              <button
                                type="button"
                                onClick={async () => {
                                  setErrMsg(null);
                                  try {
                                    await onDeleteSecret(n);
                                    setConfirmSecretName(null);
                                    setStatusMsg(`Deleted secret '${n}'.`);
                                  } catch (err) {
                                    setErrMsg(
                                      err instanceof Error
                                        ? err.message
                                        : "Failed to delete secret"
                                    );
                                  }
                                }}
                                className="px-2 py-0.5 rounded-[2px] bg-[var(--cv-loss)] text-white font-semibold"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmSecretName(null)}
                                className="px-1.5 py-0.5 rounded-[2px] border border-[var(--cv-rule)]"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmSecretName(n)}
                              className="text-[12px] text-[var(--cv-loss)] hover:underline"
                            >
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
  );
