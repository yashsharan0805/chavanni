import React from "react";
import { RecoveryKeyNotice } from "../common/RecoveryKeyNotice";
import { SettingsPasskeysCard } from "./SettingsPasskeysCard";
import { SettingsSecretsCard } from "./SettingsSecretsCard";
import { SettingsSessionsCard } from "./SettingsSessionsCard";
import { SettingsRecoveryKeyCard } from "./SettingsRecoveryKeyCard";
import type { components } from "../../api/schema";
import { Card } from "../ui";

type PasskeyDto = components["schemas"]["PasskeyDto"];
type SessionDto = components["schemas"]["SessionDto"];
type RecoveryKeyStatusDto = components["schemas"]["RecoveryKeyStatusDto"];
type RecoveryKeyCreatedResponse = components["schemas"]["RecoveryKeyCreatedResponse"];

export const SettingsSecurityTab: React.FC<{
  launchMode?: "start" | "web";
  currentRpId?: string | null;
  issuedPasskeyRecoveryKey: string | null;
  setIssuedPasskeyRecoveryKey: React.Dispatch<React.SetStateAction<string | null>>;
  passkeyLabel: string;
  setPasskeyLabel: React.Dispatch<React.SetStateAction<string>>;
  busy: boolean;
  handleRegisterExtraPasskey: () => Promise<void>;
  passkeys: PasskeyDto[];
  confirmPasskeyId: number | null;
  setConfirmPasskeyId: React.Dispatch<React.SetStateAction<number | null>>;
  onDeletePasskey: (id: number) => Promise<number>;
  secretNames: string[];
  secretName: string;
  setSecretName: React.Dispatch<React.SetStateAction<string>>;
  secretVal: string;
  setSecretVal: React.Dispatch<React.SetStateAction<string>>;
  onSaveSecret: (name: string, value: string) => Promise<void>;
  onDeleteSecret: (name: string) => Promise<void>;
  confirmSecretName: string | null;
  setConfirmSecretName: React.Dispatch<React.SetStateAction<string | null>>;
  sessions: SessionDto[];
  confirmSignOutOthers: boolean;
  setConfirmSignOutOthers: React.Dispatch<React.SetStateAction<boolean>>;
  onSignOutOtherSessions: () => Promise<number>;
  onSignOutSession: (id: number) => Promise<void>;
  recoveryKeyStatus: RecoveryKeyStatusDto | null;
  newRecoveryKey: RecoveryKeyCreatedResponse | null;
  setNewRecoveryKey: React.Dispatch<React.SetStateAction<RecoveryKeyCreatedResponse | null>>;
  confirmRecoveryKey: boolean;
  setConfirmRecoveryKey: React.Dispatch<React.SetStateAction<boolean>>;
  onCreateRecoveryKey: () => Promise<RecoveryKeyCreatedResponse>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = (props) => {
  const {
    launchMode = "web",
    currentRpId = null,
    issuedPasskeyRecoveryKey,
    setIssuedPasskeyRecoveryKey,
    passkeyLabel,
    setPasskeyLabel,
    busy,
    handleRegisterExtraPasskey,
    passkeys,
    confirmPasskeyId,
    setConfirmPasskeyId,
    onDeletePasskey,
    secretNames,
    secretName,
    setSecretName,
    secretVal,
    setSecretVal,
    onSaveSecret,
    onDeleteSecret,
    confirmSecretName,
    setConfirmSecretName,
    sessions,
    confirmSignOutOthers,
    setConfirmSignOutOthers,
    onSignOutOtherSessions,
    onSignOutSession,
    recoveryKeyStatus,
    newRecoveryKey,
    setNewRecoveryKey,
    confirmRecoveryKey,
    setConfirmRecoveryKey,
    onCreateRecoveryKey,
    setErrMsg,
    setStatusMsg,
  } = props;
  return (
    <div className="space-y-4">
      {issuedPasskeyRecoveryKey && (
        <Card className="p-4 sm:p-5">
          <RecoveryKeyNotice
            recoveryKey={issuedPasskeyRecoveryKey}
            title="Passkey registered. Save your recovery key."
            titleLevel="h2"
            description="This recovery key is shown once and stored only as a one-way hash. Store it somewhere safe, away from this computer, to regain access if you lose your device. It will not be shown again."
            onDismiss={() => setIssuedPasskeyRecoveryKey(null)}
          />
        </Card>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SettingsPasskeysCard
          launchMode={launchMode}
          currentRpId={currentRpId}
          passkeys={passkeys}
          busy={busy}
          passkeyLabel={passkeyLabel}
          setPasskeyLabel={setPasskeyLabel}
          handleRegisterExtraPasskey={handleRegisterExtraPasskey}
          confirmPasskeyId={confirmPasskeyId}
          setConfirmPasskeyId={setConfirmPasskeyId}
          onDeletePasskey={onDeletePasskey}
          setErrMsg={setErrMsg}
          setStatusMsg={setStatusMsg}
        />
        <SettingsSecretsCard
          secretNames={secretNames}
          secretName={secretName}
          setSecretName={setSecretName}
          secretVal={secretVal}
          setSecretVal={setSecretVal}
          onSaveSecret={onSaveSecret}
          onDeleteSecret={onDeleteSecret}
          confirmSecretName={confirmSecretName}
          setConfirmSecretName={setConfirmSecretName}
          setErrMsg={setErrMsg}
          setStatusMsg={setStatusMsg}
        />
        <SettingsSessionsCard
          sessions={sessions}
          confirmSignOutOthers={confirmSignOutOthers}
          setConfirmSignOutOthers={setConfirmSignOutOthers}
          onSignOutOtherSessions={onSignOutOtherSessions}
          onSignOutSession={onSignOutSession}
          setErrMsg={setErrMsg}
          setStatusMsg={setStatusMsg}
        />
        <SettingsRecoveryKeyCard
          launchMode={launchMode}
          recoveryKeyStatus={recoveryKeyStatus}
          newRecoveryKey={newRecoveryKey}
          setNewRecoveryKey={setNewRecoveryKey}
          confirmRecoveryKey={confirmRecoveryKey}
          setConfirmRecoveryKey={setConfirmRecoveryKey}
          onCreateRecoveryKey={onCreateRecoveryKey}
          setIssuedPasskeyRecoveryKey={setIssuedPasskeyRecoveryKey}
          setErrMsg={setErrMsg}
        />
      </div>
    </div>
  );
};
