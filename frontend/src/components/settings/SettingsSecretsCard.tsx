import React from "react";
import { Button, Card, Input } from "../ui";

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
          <Card className="p-5 space-y-3">
            <h2 className="text-lg font-semibold">
              Encrypted Secrets &amp; CAS PDF Passwords
            </h2>
            <p className="text-sm text-ink-muted">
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
                <Input
                  required
                  mono
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  placeholder="cas_password_aarav"
                />
                <Input
                  required
                  type="password"
                  value={secretVal}
                  onChange={(e) => setSecretVal(e.target.value)}
                  placeholder="Secret / CAS password"
                />
              </div>
              <Button type="submit">Save encrypted secret</Button>
            </form>

            <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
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
                      <td colSpan={2} className="text-center py-4 text-ink-muted">
                        No encrypted secrets stored.
                      </td>
                    </tr>
                  ) : (
                    secretNames.map((n) => (
                      <tr key={n}>
                        <td className="font-mono-code font-semibold">{n}</td>
                        <td>
                          {confirmSecretName === n ? (
                            <span className="inline-flex items-center gap-1.5 text-xs">
                              <Button
                                variant="danger"
                                size="sm"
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
                              >
                                Delete
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => setConfirmSecretName(null)}>
                                Cancel
                              </Button>
                            </span>
                          ) : (
                            <Button variant="danger-quiet" size="sm" onClick={() => setConfirmSecretName(n)}>
                              Delete
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
  );
