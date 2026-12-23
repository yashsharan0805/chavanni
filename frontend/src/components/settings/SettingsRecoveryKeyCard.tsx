import { KeyRound } from "lucide-react";
import React from "react";
import type { components } from "../../api/schema";
import { RecoveryKeyNotice } from "../common/RecoveryKeyNotice";
import { formatIstDate } from "../../lib/istDate";

type RecoveryKeyStatusDto = components["schemas"]["RecoveryKeyStatusDto"];
type RecoveryKeyCreatedResponse = components["schemas"]["RecoveryKeyCreatedResponse"];

export const SettingsRecoveryKeyCard: React.FC<{
  launchMode?: "start" | "web";
  recoveryKeyStatus: RecoveryKeyStatusDto | null;
  newRecoveryKey: RecoveryKeyCreatedResponse | null;
  setNewRecoveryKey: React.Dispatch<React.SetStateAction<RecoveryKeyCreatedResponse | null>>;
  confirmRecoveryKey: boolean;
  setConfirmRecoveryKey: React.Dispatch<React.SetStateAction<boolean>>;
  onCreateRecoveryKey: () => Promise<RecoveryKeyCreatedResponse>;
  setIssuedPasskeyRecoveryKey: React.Dispatch<React.SetStateAction<string | null>>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  launchMode = "web",
  recoveryKeyStatus,
  newRecoveryKey,
  setNewRecoveryKey,
  confirmRecoveryKey,
  setConfirmRecoveryKey,
  onCreateRecoveryKey,
  setIssuedPasskeyRecoveryKey,
  setErrMsg,
}) => (
          <div className="cv-card p-5 space-y-3 lg:col-span-2">
            <h2 className="text-[15px] font-semibold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-[var(--cv-accent)]" />
              <span>Recovery key</span>
            </h2>
            <p className="text-[12px] text-[var(--cv-ink-muted)]">
              {recoveryKeyStatus?.active
                ? `You have an unused recovery key (made ${recoveryKeyStatus.created_at ? formatIstDate(recoveryKeyStatus.created_at) : "earlier"}). It lets you sign in once if you lose every passkey.`
                : recoveryKeyStatus?.used_at
                  ? `Your recovery key was used on ${formatIstDate(recoveryKeyStatus.used_at)} and no longer works. Create a new one so you are not locked out if you lose your passkeys.`
                  : launchMode === "start"
                    ? "A recovery key is created automatically if you add a passkey, and you can always sign in locally by running chavanni start."
                    : "You have no recovery key. Create one so you are not locked out if you lose your passkeys."}{" "}
              A new key replaces the old one, which then stops working. Keep it somewhere safe,
              away from this computer.
            </p>
            {confirmRecoveryKey ? (
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="text-[var(--cv-ink-muted)]">
                  {recoveryKeyStatus?.active
                    ? "Replace the current recovery key?"
                    : "Create a recovery key?"}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    setErrMsg(null);
                    try {
                      setNewRecoveryKey(await onCreateRecoveryKey());
                      setIssuedPasskeyRecoveryKey(null);
                      setConfirmRecoveryKey(false);
                    } catch (err) {
                      setErrMsg(
                        err instanceof Error ? err.message : "Failed to create recovery key"
                      );
                    }
                  }}
                  className="px-3 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] font-semibold"
                >
                  {recoveryKeyStatus?.active ? "Replace key" : "Create key"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRecoveryKey(false)}
                  className="px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmRecoveryKey(true)}
                className="px-3.5 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[13px] font-semibold hover:border-[var(--cv-accent)]"
              >
                {recoveryKeyStatus?.active ? "Create a new recovery key" : "Create a recovery key"}
              </button>
            )}
            {newRecoveryKey && (
              <RecoveryKeyNotice
                recoveryKey={newRecoveryKey.recovery_key}
                title="Save this recovery key now (shown once). The old key no longer works."
                onDismiss={() => setNewRecoveryKey(null)}
              />
            )}
          </div>
  );
