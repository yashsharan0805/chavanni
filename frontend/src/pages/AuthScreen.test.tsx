import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AuthScreen } from "./AuthScreen";

describe("AuthScreen", () => {
  it("renders local reopen instructions without bootstrap or Docker commands in start mode without passkeys", () => {
    render(
      <AuthScreen
        hasPasskeys={false}
        rpId="chavanni.localhost"
        launchMode="start"
        onAuthenticated={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Sign in to Chavanni" })).toBeTruthy();
    expect(screen.getAllByText("chavanni start").length).toBeGreaterThan(0);
    expect(screen.getByText(/Local-first & private/)).toBeTruthy();
    expect(screen.queryByText(/Passkey protected/)).toBeNull();
    expect(screen.getByText("uv run chavanni start")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/bootstrap token/i)).toBeNull();
    expect(screen.queryByText(/auth bootstrap/i)).toBeNull();
    expect(screen.queryByText(/docker/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /recovery key/i })).toBeNull();
  });

  it("renders passkey button, rpId, recovery link, and reopen option in start mode with passkeys", () => {
    render(
      <AuthScreen
        hasPasskeys={true}
        rpId="chavanni.localhost"
        launchMode="start"
        onAuthenticated={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Sign in with Passkey" })).toBeTruthy();
    expect(screen.getByText("RP: chavanni.localhost")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Use 128-bit recovery key/i })).toBeTruthy();
    expect(screen.getByText("Or reopen Chavanni to sign in automatically")).toBeTruthy();
    expect(screen.getByText("chavanni start")).toBeTruthy();
    expect(screen.getByText(/Passkey protected/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/bootstrap token/i)).toBeNull();
    expect(screen.queryByText(/auth bootstrap/i)).toBeNull();
    expect(screen.queryByText(/docker/i)).toBeNull();
  });

  it.each([true, false])(
    "names no terminal command in the desktop app (passkeys: %s)",
    (hasPasskeys) => {
      const { container } = render(
        <AuthScreen
          hasPasskeys={hasPasskeys}
          rpId="chavanni.localhost"
          launchMode="start"
          isDesktopApp
          onAuthenticated={vi.fn()}
        />
      );

      expect(screen.getByText(/open the Chavanni app again/i)).toBeTruthy();
      expect(container.textContent).not.toContain("chavanni start");
      expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
    }
  );

  it("renders only reopen instructions in start mode when webauthnError is set", () => {
    render(
      <AuthScreen
        hasPasskeys={true}
        rpId="chavanni.localhost"
        launchMode="start"
        webauthnError="Passkeys are unavailable on this host."
        onAuthenticated={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Sign in to Chavanni" })).toBeTruthy();
    expect(screen.getByText("Passkeys are unavailable on this host.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sign in with Passkey/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /recovery key/i })).toBeNull();
  });

  it("offers bootstrap registration fallback in web mode when hasLegacyPasskeys is true", () => {
    render(
      <AuthScreen
        hasPasskeys={true}
        rpId="chavanni.example.com"
        launchMode="web"
        hasLegacyPasskeys={true}
        onAuthenticated={vi.fn()}
      />
    );

    const legacyBtn = screen.getByRole("button", {
      name: "Moved to a new address? Register with a bootstrap token",
    });
    expect(legacyBtn).toBeTruthy();

    fireEvent.click(legacyBtn);

    expect(screen.getByPlaceholderText(/Paste token from terminal/i)).toBeTruthy();
    expect(screen.getByText("uv run chavanni auth bootstrap")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to passkey sign in" })).toBeTruthy();
  });
});
