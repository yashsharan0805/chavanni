import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { DatabaseBackupCard } from "./DatabaseBackupCard";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];

const SAMPLE_TS = new Date(Date.UTC(2026, 0, 1, 0, 0)).toISOString();
const SAMPLE_DAILY_NAME = ["chavanni", "2026", "01", "01"].join("-") + ".db";

function makeSummary(overrides: Partial<SettingsSummaryResponse> = {}): SettingsSummaryResponse {
  return {
    db_path: "/data/chavanni.db",
    schema_version: 2,
    db_size_bytes: 24576,
    journal_mode: "wal",
    mcp_http_enabled: false,
    mcp_http_url: "http://localhost:8765/mcp",
    mcp_stdio_command: "uv run chavanni mcp",
    mcp_stdio_argv: ["uv", "run", "chavanni", "mcp"],
    preferences: {},
    dismissed_notes_count: 0,
    backups: [
      {
        name: SAMPLE_DAILY_NAME,
        kind: "daily",
        size_bytes: 24576,
        modified_at: SAMPLE_TS,
        path: `/data/backups/daily/${SAMPLE_DAILY_NAME}`,
        restore_command: `uv run chavanni restore /data/backups/daily/${SAMPLE_DAILY_NAME}`,
        verified: true,
        is_bundle: false,
      },
      {
        name: "chavanni-pre-restore-20260101T000000-unverified.db",
        kind: "pre-restore",
        size_bytes: 4096,
        modified_at: SAMPLE_TS,
        path: "/data/backups/pre-restore/chavanni-pre-restore-20260101T000000-unverified.db",
        restore_command: null,
        verified: false,
        is_bundle: false,
      },
    ],
    scheduled_jobs: [],
    ignored_instruments: [],
    imports_path: "/data/imports",
    raw_statements_count: 0,
    raw_statements_size_bytes: 0,
    resolved_inbox_files_count: 0,
    second_backup: null,
    ...overrides,
  };
}

describe("DatabaseBackupCard", () => {
  it("hides CLI restore commands in start mode and keeps them in web mode", () => {
    const { rerender } = render(
      <DatabaseBackupCard
        summary={makeSummary()}
        launchMode="start"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByText(/Copy restore command/i)).toBeNull();
    expect(screen.queryByText(/uv run chavanni restore/i)).toBeNull();
    expect(screen.getByRole("button", { name: `Restore ${SAMPLE_DAILY_NAME}` })).toBeTruthy();

    rerender(
      <DatabaseBackupCard
        summary={makeSummary()}
        launchMode="web"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText(/Copy restore command/i)).toBeTruthy();
    expect(screen.getByText(/uv run chavanni restore/i)).toBeTruthy();
  });

  it("disables restore controls in sample mode and requires checkbox confirmation in dialog", async () => {
    const { rerender } = render(
      <DatabaseBackupCard
        summary={makeSummary()}
        sampleMode={true}
        launchMode="web"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const sampleBtn = screen.getByRole("button", { name: `Restore ${SAMPLE_DAILY_NAME}` });
    expect((sampleBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/disabled in sample mode/i)).toBeTruthy();

    rerender(
      <DatabaseBackupCard
        summary={makeSummary()}
        sampleMode={false}
        launchMode="web"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: `Restore ${SAMPLE_DAILY_NAME}` }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    const confirmBtn = screen.getByRole("button", { name: /Restore backup/i }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    expect(confirmBtn.disabled).toBe(false);

    // Pressing Escape closes the dialog
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("hides CLI wording in KIND_NOTES for pre-migration and pre-restore in start mode", () => {
    const summaryWithTiers = makeSummary({
      backups: [
        {
          name: "chavanni-pre-migration-v1.db",
          kind: "pre-migration",
          size_bytes: 16384,
          modified_at: SAMPLE_TS,
          path: "/data/backups/pre-migration/chavanni-pre-migration-v1.db",
          restore_command:
            "uv run chavanni restore /data/backups/pre-migration/chavanni-pre-migration-v1.db",
          verified: true,
          is_bundle: false,
        },
        {
          name: "chavanni-pre-restore-bundle",
          kind: "pre-restore",
          size_bytes: 32768,
          modified_at: SAMPLE_TS,
          path: "/data/backups/pre-restore/chavanni-pre-restore-bundle",
          restore_command:
            "uv run chavanni restore /data/backups/pre-restore/chavanni-pre-restore-bundle",
          verified: true,
          is_bundle: true,
        },
      ],
    });

    const { rerender } = render(
      <DatabaseBackupCard
        summary={summaryWithTiers}
        launchMode="start"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByText(/uv run chavanni/i)).toBeNull();
    expect(screen.queryByText(/with the command shown/i)).toBeNull();
    expect(screen.getByText(/Click Restore on the entry above/i)).toBeTruthy();

    rerender(
      <DatabaseBackupCard
        summary={summaryWithTiers}
        launchMode="web"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getAllByText(/uv run chavanni/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/with the command shown/i).length).toBeGreaterThan(0);
  });

  it("copies backup path independently from restore command and shows full path on hover", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const dailyPath = `/data/backups/daily/${SAMPLE_DAILY_NAME}`;
    const bundlePath = "/data/backups/pre-restore/chavanni-pre-restore-bundle";
    const summaryWithBundle = makeSummary({
      backups: [
        {
          name: SAMPLE_DAILY_NAME,
          kind: "daily",
          size_bytes: 24576,
          modified_at: SAMPLE_TS,
          path: dailyPath,
          restore_command: `uv run chavanni restore ${dailyPath}`,
          verified: true,
          is_bundle: false,
        },
        {
          name: "chavanni-pre-restore-bundle",
          kind: "pre-restore",
          size_bytes: 32768,
          modified_at: SAMPLE_TS,
          path: bundlePath,
          restore_command: `uv run chavanni restore ${bundlePath}`,
          verified: true,
          is_bundle: true,
        },
      ],
    });

    render(
      <DatabaseBackupCard
        summary={summaryWithBundle}
        launchMode="web"
        onRunBackup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const copyDailyPathBtn = screen.getByRole("button", {
      name: `Copy path for ${SAMPLE_DAILY_NAME}`,
    });
    const copyBundlePathBtn = screen.getByRole("button", {
      name: "Copy path for chavanni-pre-restore-bundle",
    });
    expect(copyDailyPathBtn.getAttribute("title")).toBe(dailyPath);
    expect(copyBundlePathBtn.getAttribute("title")).toBe(bundlePath);

    // Clicking "Copy path" copies path and marks only that button as "Copied"
    fireEvent.click(copyDailyPathBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(dailyPath);
      expect(copyDailyPathBtn.textContent).toBe("Copied");
    });
    expect(copyBundlePathBtn.textContent).toBe("Copy path");
    expect(screen.getAllByText(/Copy restore command/i).length).toBe(2);

    // Clicking "Copy restore command" switches copied state without clashing with "Copy path"
    const copyRestoreBtns = screen.getAllByRole("button", { name: /Copy restore command/i });
    fireEvent.click(copyRestoreBtns[0]);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(`uv run chavanni restore ${dailyPath}`);
      expect(copyRestoreBtns[0].textContent).toBe("Copied");
    });
    expect(copyDailyPathBtn.textContent).toBe("Copy path");

    // Works for pre-restore bundle folder too
    fireEvent.click(copyBundlePathBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(bundlePath);
      expect(copyBundlePathBtn.textContent).toBe("Copied");
    });
  });
});
