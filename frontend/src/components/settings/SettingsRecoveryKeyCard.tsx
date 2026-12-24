import { KeyRound } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { RecoveryKeyNotice } from "../common/RecoveryKeyNotice";
import { formatIstDate } from "../../lib/istDate";
import { Button, Card } from "../ui";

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
          <Card className="p-5 space-y-3 lg:col-span-2">
            <h2 className="text-lg font-semibold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-accent" />
              <span>Recovery key</span>
            </h2>
            <p className="text-sm text-ink-muted">
              {recoveryKeyStatus?.active
                ? `You have an unused recovery key (made ${recoveryKeyStatus.created_at ? formatIstDate(recoveryKeyStatus.created_at) : "earlier"}). It lets you sign in once if you lose every passkey.`
                : recoveryKeyStatus?.used_at
                  ? `Your recovery key was used on ${formatIstDate(recoveryKeyStatus.used_at)} and no longer works. Create a new one so you are not locked out if you lose your passkeys.`
                  : launchMode === "start"
                    ? "A recovery key is created automatically if you add a passkey, and you can always sign in on this computer by opening Chavanni again."
                    : "You have no recovery key. Create one so you are not locked out if you lose your passkeys."}{" "}
              A new key replaces the old one, which then stops working. Keep it somewhere safe,
              away from this computer.
            </p>
            {confirmRecoveryKey ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-muted">
                  {recoveryKeyStatus?.active
                    ? "Replace the current recovery key?"
                    : "Create a recovery key?"}
                </span>
                <Button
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
                >
                  {recoveryKeyStatus?.active ? "Replace key" : "Create key"}
                </Button>
                <Button variant="ghost" onClick={() => setConfirmRecoveryKey(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button onClick={() => setConfirmRecoveryKey(true)}>
                {recoveryKeyStatus?.active ? "Create a new recovery key" : "Create a recovery key"}
              </Button>
            )}
            {newRecoveryKey && (
              <RecoveryKeyNotice
                recoveryKey={newRecoveryKey.recovery_key}
                title="Save this recovery key now (shown once). The old key no longer works."
                onDismiss={() => setNewRecoveryKey(null)}
              />
            )}
          </Card>
  );
