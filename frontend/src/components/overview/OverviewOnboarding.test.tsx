import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { OverviewOnboarding } from "./OverviewOnboarding";

type OverviewResponse = components["schemas"]["OverviewResponse"];

const EMPTY_OVERVIEW = {
  scope_label: "Family (All PANs)",
  holdings_count: 0,
  recent_events: [],
} as unknown as OverviewResponse;

describe("OverviewOnboarding", () => {
  it("shows second-backup-folder guidance in start mode and opens backups settings", () => {
    const onOpenBackups = vi.fn();
    render(
      <OverviewOnboarding
        data={EMPTY_OVERVIEW}
        syncing={false}
        launchMode="start"
        onOpenBackups={onOpenBackups}
        onNavigate={vi.fn()}
        onOpenManual={vi.fn()}
        onSyncAll={vi.fn()}
        onEnterSample={vi.fn()}
      />
    );

    expect(
      screen.getByRole("heading", { name: "Protect your data with a second backup folder" })
    ).toBeTruthy();
    expect(screen.getByText(/iCloud Drive, Dropbox, or an external drive/i)).toBeTruthy();
    expect(screen.getByText(/Set a passphrase for that folder/i)).toBeTruthy();

    const btn = screen.getByRole("button", { name: /Set up backup folder/i });
    fireEvent.click(btn);
    expect(onOpenBackups).toHaveBeenCalledTimes(1);
  });

  it("hides second-backup-folder guidance in web mode", () => {
    render(
      <OverviewOnboarding
        data={EMPTY_OVERVIEW}
        syncing={false}
        launchMode="web"
        onOpenBackups={vi.fn()}
        onNavigate={vi.fn()}
        onOpenManual={vi.fn()}
        onSyncAll={vi.fn()}
        onEnterSample={vi.fn()}
      />
    );

    expect(
      screen.queryByRole("heading", { name: "Protect your data with a second backup folder" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Set up backup folder/i })).toBeNull();
  });
});
