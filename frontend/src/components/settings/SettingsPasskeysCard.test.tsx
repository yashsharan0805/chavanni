import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { SettingsPasskeysCard } from "./SettingsPasskeysCard";

type PasskeyDto = components["schemas"]["PasskeyDto"];

const baseProps = {
  busy: false,
  passkeyLabel: "Workstation Passkey",
  setPasskeyLabel: vi.fn(),
  handleRegisterExtraPasskey: vi.fn().mockResolvedValue(undefined),
  confirmPasskeyId: null,
  setConfirmPasskeyId: vi.fn(),
  onDeletePasskey: vi.fn().mockResolvedValue(0),
  setErrMsg: vi.fn(),
  setStatusMsg: vi.fn(),
};

describe("SettingsPasskeysCard", () => {
  it("shows local-mode note and separates current-host and other-address passkeys", () => {
    const passkeys: PasskeyDto[] = [
      {
        id: 1,
        label: "MacBook Touch ID",
        created_at: new Date(Date.UTC(2026, 11, 1, 4, 30)).toISOString(),
        last_used_at: null,
        rp_id: "chavanni.localhost",
        matches_current_host: true,
      },
      {
        id: 2,
        label: "Home Server Key",
        created_at: new Date(Date.UTC(2026, 10, 1, 4, 30)).toISOString(),
        last_used_at: null,
        rp_id: "chavanni.home.example.com",
        matches_current_host: false,
      },
      {
        id: 3,
        label: "Legacy Key",
        created_at: new Date(Date.UTC(2026, 9, 1, 4, 30)).toISOString(),
        last_used_at: null,
        rp_id: null,
        matches_current_host: false,
      },
    ];

    render(
      <SettingsPasskeysCard
        {...baseProps}
        launchMode="start"
        currentRpId="chavanni.localhost"
        passkeys={passkeys}
      />
    );

    expect(screen.getByText(/Passkeys are optional in local mode/i)).toBeTruthy();
    expect(screen.getByText("MacBook Touch ID")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Passkeys for other addresses" })).toBeTruthy();
    expect(screen.getByText("Home Server Key")).toBeTruthy();
    expect(screen.getByText("chavanni.home.example.com")).toBeTruthy();
    expect(screen.getByText("Legacy Key")).toBeTruthy();
    expect(screen.getByText("legacy (chavanni web)")).toBeTruthy();
    expect(screen.getByText("chavanni.localhost")).toBeTruthy();
  });

  it("shows tailored empty-state copy in start mode when only other-address passkeys exist", () => {
    const passkeys: PasskeyDto[] = [
      {
        id: 2,
        label: "Server Key",
        created_at: new Date(Date.UTC(2026, 10, 1, 4, 30)).toISOString(),
        last_used_at: null,
        rp_id: "localhost",
        matches_current_host: false,
      },
    ];

    render(
      <SettingsPasskeysCard
        {...baseProps}
        launchMode="start"
        currentRpId="chavanni.localhost"
        passkeys={passkeys}
      />
    );

    expect(
      screen.getByText(
        "No passkeys registered for this address. Passkeys are optional and can be added above."
      )
    ).toBeTruthy();
    expect(screen.getByText("Server Key")).toBeTruthy();
  });

  it("keeps standard web-mode copy without local-mode note", () => {
    render(<SettingsPasskeysCard {...baseProps} launchMode="web" passkeys={[]} />);

    expect(screen.queryByText(/Passkeys are optional in local mode/i)).toBeNull();
    expect(
      screen.getByText("No passkeys registered yet. Register one above to sign in on this device.")
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Passkeys for other addresses" })).toBeNull();
  });
});
