import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingsRecoveryKeyCard } from "./SettingsRecoveryKeyCard";

const baseProps = {
  newRecoveryKey: null,
  setNewRecoveryKey: vi.fn(),
  confirmRecoveryKey: false,
  setConfirmRecoveryKey: vi.fn(),
  onCreateRecoveryKey: vi.fn(),
  setIssuedPasskeyRecoveryKey: vi.fn(),
  setErrMsg: vi.fn(),
};

describe("SettingsRecoveryKeyCard", () => {
  it("explains automatic recovery key creation and local sign-in in start mode when no key exists", () => {
    render(
      <SettingsRecoveryKeyCard
        {...baseProps}
        launchMode="start"
        recoveryKeyStatus={{ active: false, created_at: null, used_at: null }}
      />
    );

    expect(
      screen.getByText(
        /A recovery key is created automatically if you add a passkey, and you can always sign in on this computer by opening Chavanni again\./i
      )
    ).toBeTruthy();
  });

  it("keeps web-mode copy when no recovery key exists", () => {
    render(
      <SettingsRecoveryKeyCard
        {...baseProps}
        launchMode="web"
        recoveryKeyStatus={{ active: false, created_at: null, used_at: null }}
      />
    );

    expect(
      screen.getByText(/You have no recovery key\. Create one so you are not locked out/i)
    ).toBeTruthy();
  });
});
