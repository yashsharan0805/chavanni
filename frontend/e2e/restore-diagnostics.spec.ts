import fs from "node:fs";
import path from "node:path";
import { expect, signInWithCreateSession, test } from "./fixtures";
import { addAxeFailures } from "./uiChecks";

test.describe("In-app backup restore and diagnostics (#228)", () => {
  test("local backup restore, encrypted full backup restore, diagnostics & axe light/dark", async ({
    appServer,
    page,
    context,
  }, testInfo) => {
    await signInWithCreateSession(appServer, context);
    await page.goto(`${appServer.url}/#settings?tab=system`);
    await expect(page.getByRole("heading", { name: "Database & Backups" })).toBeVisible();

    // 1. Run a local backup now
    await page.getByRole("button", { name: /Run backup now/i }).click();
    await expect(page.getByText(/Backup completed and passed its consistency check/i)).toBeVisible();

    // Capture the original primary PAN label via /api/meta
    const initialMeta = await page.evaluate(async () => {
      const r = await fetch("/api/meta");
      return r.json();
    });
    const primaryPan = initialMeta.pans[0];
    expect(primaryPan).toBeTruthy();
    const originalLabel: string = primaryPan.label;

    // Download an encrypted full backup before mutating
    const passphrase = "correct-horse-battery-staple-228";
    const fullCard = page
      .getByRole("heading", { name: "Complete encrypted backup" })
      .locator("../..");
    await fullCard.getByLabel("Passphrase", { exact: true }).fill(passphrase);
    await fullCard.getByLabel("Confirm passphrase", { exact: true }).fill(passphrase);
    const [encDownload] = await Promise.all([
      page.waitForEvent("download"),
      fullCard.getByRole("button", { name: /Download encrypted full backup/i }).click(),
    ]);
    const encFilePath = testInfo.outputPath(encDownload.suggestedFilename());
    await encDownload.saveAs(encFilePath);
    expect(fs.statSync(encFilePath).size).toBeGreaterThan(100);

    // 2. Mutate the ledger (rename the primary PAN label via API)
    const mutateStatus = await page.evaluate(
      async ({ panId }) => {
        const r = await fetch(`/api/settings/pans/${encodeURIComponent(panId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: "Mutated Before Local Restore" }),
        });
        return r.status;
      },
      { panId: primaryPan.pan_id }
    );
    expect(mutateStatus).toBe(200);

    // 3. In-app local backup restore
    const restoreBtn = page.getByRole("button", { name: /^Restore chavanni-\d{4}-\d{2}-\d{2}\.db$/ }).first();
    await restoreBtn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const confirmRestoreBtn = dialog.getByRole("button", { name: /^Restore backup$/ });
    await expect(confirmRestoreBtn).toBeDisabled();
    await dialog.getByRole("checkbox").check();
    await expect(confirmRestoreBtn).toBeEnabled();
    await confirmRestoreBtn.click();

    // Post-restore banner appears, session remains active, and Settings stays on Sync & Backups
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Restored backup:/i)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Database & Backups" })).toBeVisible();

    const afterLocalMeta = await page.evaluate(async () => {
      const r = await fetch("/api/meta");
      return r.json();
    });
    expect(afterLocalMeta.pans[0].label).toBe(originalLabel);

    // 4. Mutate again, then test encrypted full backup upload (wrong passphrase -> error, then right passphrase -> restored)
    const mutateStatus2 = await page.evaluate(
      async ({ panId }) => {
        const r = await fetch(`/api/settings/pans/${encodeURIComponent(panId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: "Mutated Before Encrypted Restore" }),
        });
        return r.status;
      },
      { panId: primaryPan.pan_id }
    );
    expect(mutateStatus2).toBe(200);

    await fullCard.getByLabel(/Encrypted backup file/i).setInputFiles(encFilePath);
    await fullCard.getByLabel(/Backup passphrase/i).fill("wrong-passphrase-value-999");
    await fullCard.getByRole("button", { name: /Restore from encrypted backup/i }).click();

    await expect(dialog).toBeVisible();
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button", { name: /^Restore backup$/ }).click();
    await expect(dialog.getByRole("alert")).toContainText(/Wrong passphrase/i);

    // Close dialog, enter correct passphrase, confirm
    await dialog.getByRole("button", { name: /^Cancel$/ }).click();
    await expect(dialog).toBeHidden();
    await fullCard.getByLabel(/Backup passphrase/i).fill(passphrase);
    await fullCard.getByRole("button", { name: /Restore from encrypted backup/i }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button", { name: /^Restore backup$/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Restored backup:/i)).toBeVisible();

    const afterEncMeta = await page.evaluate(async () => {
      const r = await fetch("/api/meta");
      return r.json();
    });
    expect(afterEncMeta.pans[0].label).toBe(originalLabel);

    // 5. Diagnostics: view recent logs & download diagnostics (.txt)
    await page.getByRole("button", { name: /View recent logs/i }).click();
    await expect(page.getByLabel("Recent diagnostic logs")).toBeVisible();
    const [diagDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /Download diagnostics \(\.txt\)/i }).click(),
    ]);
    expect(diagDownload.suggestedFilename()).toMatch(/^chavanni-diagnostics-\d{4}-\d{2}-\d{2}\.txt$/);
    const diagPath = testInfo.outputPath(path.basename(diagDownload.suggestedFilename()));
    await diagDownload.saveAs(diagPath);
    const diagText = fs.readFileSync(diagPath, "utf-8");
    expect(diagText).toContain("=== Chavanni Diagnostics ===");
    expect(diagText).not.toContain(primaryPan.pan);

    // 6. WCAG 2.2 AA axe-core checks in light & dark themes (including open dialog)
    const axeFailures: string[] = [];
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.documentElement.classList.remove("dark");
    });
    await addAxeFailures(page, "Settings Sync & Backups (light)", axeFailures);

    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.classList.add("dark");
    });
    await addAxeFailures(page, "Settings Sync & Backups (dark)", axeFailures);

    // Also check RestoreConfirmDialog in dark theme
    await page
      .getByRole("button", { name: /^Restore chavanni-\d{4}-\d{2}-\d{2}\.db$/ })
      .first()
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await addAxeFailures(page, "RestoreConfirmDialog (dark)", axeFailures);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    expect(axeFailures, axeFailures.join("\n")).toEqual([]);
  });
});
