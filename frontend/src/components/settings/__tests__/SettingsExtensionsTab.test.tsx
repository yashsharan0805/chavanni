import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsExtensionsTab } from "../SettingsExtensionsTab";

afterEach(() => {
  cleanup();
});

const COVERAGE_ON = {
  total_shares_checked: 42,
  held_equity_count: 42,
  nse_official_count: 39,
  bse_price_only_count: 3,
  uncovered_count: 0,
  checked_through: [2026, 12, 21].join("-"),
  nse_membership_date: [2026, 12, 21].join("-"),
  sync_enabled: true,
  proposer_enabled: true,
  summary_text:
    "Checked 42 shares to 21 Dec. 3 BSE-only shares were checked by price only.",
};

describe("SettingsExtensionsTab", () => {
  it("renders coverage summary, toggles proposer, and runs proposer job", async () => {
    const onUpdatePreferences = vi.fn().mockResolvedValue({ preferences: {} });
    const onRunJob = vi.fn().mockResolvedValue({
      job_name: "propose-corporate-actions",
      status: "ok",
      summary: {
        feed_rows_scanned: 12,
        proposals_submitted: 2,
        notices_submitted: 1,
        sync_skipped: false,
        sync_ok: true,
      },
    });
    const onOpenMcpTab = vi.fn();
    const setErrMsg = vi.fn();
    const setStatusMsg = vi.fn();

    render(
      <SettingsExtensionsTab
        summary={
          {
            preferences: { builtin_ca_proposer_enabled: "true" },
            corporate_action_coverage: COVERAGE_ON,
          } as never
        }
        sampleMode={false}
        onUpdatePreferences={onUpdatePreferences}
        onRunJob={onRunJob}
        onOpenMcpTab={onOpenMcpTab}
        setErrMsg={setErrMsg}
        setStatusMsg={setStatusMsg}
      />
    );

    expect(
      screen.getByText(
        "Checked 42 shares to 21 Dec. 3 BSE-only shares were checked by price only."
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /run proposer now/i }));
    await waitFor(() => {
      expect(onRunJob).toHaveBeenCalledWith("propose-corporate-actions");
      expect(setStatusMsg).toHaveBeenCalledWith(
        "Scanned 12 corporate-action rows: 2 proposals and 1 notice added to Inbox."
      );
    });

    fireEvent.click(screen.getByRole("switch", { name: /built-in corporate-action proposer/i }));
    await waitFor(() => {
      expect(onUpdatePreferences).toHaveBeenCalledWith({
        builtin_ca_proposer_enabled: "false",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /connected apps & ai/i }));
    expect(onOpenMcpTab).toHaveBeenCalled();
  });

  it("reports accurate proposer outcome for zero matches, sync off, and sync errors", async () => {
    const onRunJob = vi
      .fn()
      .mockResolvedValueOnce({
        job_name: "propose-corporate-actions",
        status: "ok",
        summary: {
          feed_rows_scanned: 8,
          proposals_submitted: 0,
          notices_submitted: 0,
          sync_skipped: false,
          sync_ok: true,
        },
      })
      .mockResolvedValueOnce({
        job_name: "propose-corporate-actions",
        status: "ok",
        summary: {
          feed_rows_scanned: 0,
          proposals_submitted: 0,
          notices_submitted: 0,
          sync_skipped: true,
          sync_ok: null,
        },
      })
      .mockResolvedValueOnce({
        job_name: "propose-corporate-actions",
        status: "ok",
        summary: {
          feed_rows_scanned: 4,
          proposals_submitted: 1,
          notices_submitted: 0,
          proposals_created: 1,
          notices_created: 0,
          proposals_deduplicated: 0,
          notices_deduplicated: 0,
          sync_skipped: false,
          sync_ok: false,
          sync_error: "BSE download failed: HTTP 403",
        },
      })
      .mockResolvedValueOnce({
        job_name: "propose-corporate-actions",
        status: "ok",
        summary: {
          feed_rows_scanned: 4,
          proposals_submitted: 1,
          notices_submitted: 0,
          proposals_created: 0,
          notices_created: 0,
          proposals_deduplicated: 1,
          notices_deduplicated: 0,
          sync_skipped: false,
          sync_ok: true,
        },
      })
      .mockResolvedValueOnce({
        job_name: "propose-corporate-actions",
        status: "ok",
        summary: {
          feed_rows_scanned: 6,
          proposals_submitted: 3,
          notices_submitted: 0,
          proposals_created: 1,
          notices_created: 0,
          proposals_deduplicated: 2,
          notices_deduplicated: 0,
          sync_skipped: false,
          sync_ok: true,
        },
      });
    const setErrMsg = vi.fn();
    const setStatusMsg = vi.fn();

    render(
      <SettingsExtensionsTab
        summary={
          {
            preferences: { builtin_ca_proposer_enabled: "true" },
            corporate_action_coverage: COVERAGE_ON,
          } as never
        }
        sampleMode={false}
        onUpdatePreferences={vi.fn()}
        onRunJob={onRunJob}
        onOpenMcpTab={vi.fn()}
        setErrMsg={setErrMsg}
        setStatusMsg={setStatusMsg}
      />
    );

    const btn = screen.getByRole("button", { name: /run proposer now/i });

    fireEvent.click(btn);
    await waitFor(() => {
      expect(setStatusMsg).toHaveBeenCalledWith(
        "Scanned 8 corporate-action rows — no matching corporate actions found for your holdings."
      );
    });

    fireEvent.click(btn);
    await waitFor(() => {
      expect(setStatusMsg).toHaveBeenCalledWith(
        "Corporate-action data sync is off (0 rows scanned). Turn on Corporate-action data sync in Settings → Sync & Backups to fetch NSE/BSE notices."
      );
    });

    fireEvent.click(btn);
    await waitFor(() => {
      expect(setErrMsg).toHaveBeenCalledWith(
        "Corporate-action sync had an error (BSE download failed: HTTP 403). Scanned 4 corporate-action rows: 1 proposal and 0 notices added to Inbox."
      );
    });

    fireEvent.click(btn);
    await waitFor(() => {
      expect(setStatusMsg).toHaveBeenCalledWith(
        "Scanned 4 corporate-action rows — no new corporate actions added (1 already in Inbox)."
      );
    });

    fireEvent.click(btn);
    await waitFor(() => {
      expect(setStatusMsg).toHaveBeenCalledWith(
        "Scanned 6 corporate-action rows: 1 proposal and 0 notices added to Inbox (2 already in Inbox)."
      );
    });
  });
});
