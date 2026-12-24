import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, signInWithCreateSession, test } from "./fixtures";
import { HOLDING } from "./testData";
import { addAxeFailures, measureSidewaysOverflow } from "./uiChecks";

const PASSPHRASE = "correct horse battery staple";

function filesIn(folder: string): string[] {
  return ["daily", "monthly"]
    .flatMap((kind) => {
      const dir = path.join(folder, kind);
      return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => `${kind}/${name}`) : [];
    })
    .filter((name) => !name.endsWith(".json"));
}

function card(page: Page, heading: string) {
  return page.locator(".cv-card").filter({ has: page.getByRole("heading", { name: heading }) });
}

async function runBackup(page: Page) {
  const done = page.waitForResponse((r) => r.url().endsWith("/api/jobs/backup/run"));
  await page.getByRole("button", { name: "Run backup now" }).click();
  expect((await done).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Run backup now" })).toBeEnabled();
}

test("encrypt the second folder, replace its readable copies and restore from it (#209)", async ({
  appServer,
  page,
  context,
}) => {
  const folder = path.join(appServer.temp.root, "cloud-drive");
  fs.mkdirSync(folder);
  await signInWithCreateSession(appServer, context);
  await page.goto(`${appServer.url}/#settings?tab=system`);

  const second = card(page, "Second backup folder");
  await second.getByLabel("Second backup folder path").fill(folder);
  await second.getByRole("button", { name: "Save folder" }).click();
  await second.getByRole("button", { name: "Use this folder for this installation" }).click();
  await runBackup(page);
  await expect.poll(() => filesIn(folder).filter((f) => f.endsWith(".db")).length).toBe(2);

  await second.getByRole("button", { name: "Set a passphrase" }).click();
  await second.getByLabel("Folder passphrase", { exact: true }).fill(PASSPHRASE);
  await second.getByLabel("Folder passphrase again").fill(PASSPHRASE);
  await second.getByRole("button", { name: "Turn on encryption" }).click();
  await expect(second.getByRole("button", { name: "Change passphrase" })).toBeVisible();
  // Nothing to fall back on yet, so the readable copies can't be deleted.
  const deletePlain = second.getByRole("button", { name: "Delete unencrypted copies" });
  await expect(deletePlain).toHaveCount(0);

  await runBackup(page);
  await expect(deletePlain).toBeVisible();

  const failures: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
      document.documentElement.classList.toggle("dark", name === "dark");
    }, theme);
    await addAxeFailures(page, `encrypted folder (${theme})`, failures);
    await deletePlain.click();
    await addAxeFailures(page, `delete copies dialog (${theme})`, failures);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(deletePlain).toBeFocused();
  }
  expect(failures, failures.join("\n")).toEqual([]);

  await deletePlain.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete copies" }).click();
  // The page behind an open dialog is hidden from roles, so wait for the dialog itself to go.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(deletePlain).toHaveCount(0);
  const left = filesIn(folder);
  expect(left).toHaveLength(2);
  expect(left.every((name) => name.endsWith(".chavanni-backup"))).toBe(true);

  // The daily file is a complete backup: change something, then restore it by upload.
  const label = () =>
    page.evaluate(async () => (await (await fetch("/api/meta")).json()).pans[0].label as string);
  const original = await label();
  await page.evaluate(async () => {
    const meta = await (await fetch("/api/meta")).json();
    await fetch(`/api/settings/pans/${meta.pans[0].pan_id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Changed after the backup" }),
    });
  });
  expect(await label()).toBe("Changed after the backup");
  const full = card(page, "Complete encrypted backup");
  const daily = left.find((name) => name.startsWith("daily/"));
  await full.getByLabel("Encrypted backup file").setInputFiles(path.join(folder, daily!));
  await full.getByLabel("Backup passphrase").fill(PASSPHRASE);
  await full.getByRole("button", { name: "Restore from encrypted backup" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Restore backup" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(label).toBe(original);

  // The restored installation carries on encrypting without being asked anything.
  await runBackup(page);
  await expect(second.getByRole("button", { name: "Change passphrase" })).toBeVisible();
  expect(filesIn(folder).every((name) => name.endsWith(".chavanni-backup"))).toBe(true);
});

test("import without keeping the statement, then delete the saved ones after a warning (#209)", async ({
  appServer,
  page,
  context,
}) => {
  const imports = path.join(appServer.temp.env.CHAVANNI_DATA_DIR!, "imports");
  await signInWithCreateSession(appServer, context);
  await page.goto(`${appServer.url}/#settings?tab=system`);
  const saved = () => fs.readdirSync(imports);
  const before = saved();
  expect(before.length).toBeGreaterThan(0);

  const statements = card(page, "Original statements");
  const keep = statements.getByRole("checkbox", { name: /Keep original statement files/ });
  await expect(keep).toBeChecked();
  await keep.click();
  await expect(keep).not.toBeChecked();
  await expect(keep).toBeEnabled();

  const units = async () =>
    page.evaluate(async (ticker) => {
      const rows = await (await fetch("/api/holdings")).json();
      return Number(rows.find((h: { ticker: string }) => h.ticker === ticker)?.units ?? 0);
    }, HOLDING.ticker);
  const unitsBefore = await units();
  await page.goto(`${appServer.url}/#inbox?tab=upload`);
  const csv = [
    "account,pan,kind,isin,ticker,name,event_type,trade_date,quantity,price,amount,fees",
    `${HOLDING.account},${HOLDING.pan},equity,,${HOLDING.ticker},${HOLDING.name},BUY,2025-08-04,1,100.00,100.00,0`,
    "",
  ].join("\n");
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "not-kept.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await page.getByRole("button", { name: /Commit 1 transaction/ }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();
  expect(await units()).toBe(unitsBefore + 1);
  expect(saved()).toEqual(before);

  await page.goto(`${appServer.url}/#settings?tab=system`);
  await page.setViewportSize({ width: 390, height: 844 });
  const remove = statements.getByRole("button", { name: "Delete saved statements" });
  await remove.click();
  const warning = page.getByRole("alertdialog");
  await expect(warning).toContainText("can't be undone");
  await expect(warning.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect((await measureSidewaysOverflow(page)).offenders).toEqual([]);
  const failures: string[] = [];
  await addAxeFailures(page, "delete statements dialog (phone)", failures);
  expect(failures, failures.join("\n")).toEqual([]);
  await warning.getByRole("button", { name: "Cancel" }).click();
  expect(saved()).toEqual(before);

  await remove.click();
  await warning.getByRole("button", { name: "Delete statements" }).click();
  await expect(warning).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(saved()).toEqual([]);
  expect(await units()).toBe(unitsBefore + 1);
  await page.reload();
  await expect(keep).not.toBeChecked();
});
