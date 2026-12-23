import type { Page } from "@playwright/test";
import {
  disposeServer,
  expect,
  signInWithCreateSession,
  startServer,
  test,
  type AppServer,
} from "./fixtures";

let server: AppServer;

test.beforeAll(async () => {
  server = await startServer({ dataset: "one_pan" });
});

test.afterAll(async () => {
  if (!server) return;
  try {
    server.assertNoOutside("during the import batch browser test");
  } finally {
    await disposeServer(server);
  }
});

async function openInbox(page: Page): Promise<void> {
  await signInWithCreateSession(server, page.context());
  await page.goto(`${server.url}/inbox`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

test("a broker and demat file in one batch re-reads the later file and waits for Commit again", async ({
  page,
}) => {
  await openInbox(page);
  // Give the new instrument a known price so the post-import refresh makes no outside request.
  server.runPython([
    "-c",
    [
      "import os, sqlite3",
      "from chavanni.core.clock import today_ist",
      "con = sqlite3.connect(os.path.join(os.environ['CHAVANNI_DATA_DIR'], 'chavanni.db'))",
      "con.execute(\"INSERT OR IGNORE INTO instruments (kind, isin, ticker, exchange, name) VALUES ('equity','INE040A01034','HDFCBANK','NSE','HDFC Bank Ltd')\")",
      "iid = con.execute(\"SELECT id FROM instruments WHERE isin='INE040A01034'\").fetchone()[0]",
      "con.execute(\"INSERT OR REPLACE INTO prices (instrument_id, as_of, source, price, prev_close, currency) VALUES (?,?, 'manual','1000.00', NULL, 'INR')\", (iid, today_ist().isoformat()))",
      "con.commit(); con.close()",
    ].join("\n"),
  ]);
  const tradebook = [
    "symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time",
    "HDFCBANK,INE040A01034,2025-09-10,NSE,EQ,EQ,buy,false,3,1000.00,T1,1,2025-09-10T10:00:00",
    "",
  ].join("\n");
  const cdsl = [
    '"BO ID","1208160012345678"',
    '"PAN","AAAAA1111A"',
    '"Period","01-09-2025 to 30-09-2025"',
    "",
    '"Txn Date","Settlement ID","ISIN","Security Description","Debit/Credit","Quantity","Current Balance","Counter Party BO ID","Description"',
    '"11-09-2025","S1","INE040A01034","HDFC BANK LTD EQ","CR","3.000","3.000","1208160000000000","Market Purchase"',
    "",
  ].join("\n");
  await page.locator('input[type="file"]').setInputFiles([
    { name: "a_zerodha_sep.csv", mimeType: "text/csv", buffer: Buffer.from(tradebook) },
    { name: "b_cdsl_sep.csv", mimeType: "text/csv", buffer: Buffer.from(cdsl) },
  ]);
  await expect(page.getByText("2 files queued")).toBeVisible();
  await page.getByRole("button", { name: "Preview 2 files" }).click();
  await expect(page.getByRole("heading", { name: "Batch diff preview: 2 files" })).toBeVisible();
  await page.getByRole("button", { name: /^Commit 2 files/ }).click();

  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();
  await expect(page.getByText(/1 file waits/)).toBeVisible();
  await expect(
    page.getByText(
      "A file you just imported changed what this one adds. Check it and press Commit again."
    )
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Diff preview: b_cdsl_sep.csv" })).toBeVisible();

  const again = page.getByRole("button", { name: /^Commit 0 transactions/ });
  await expect(again).toBeEnabled();
  await again.click();
  await expect(page.getByText(/Committed 1 file: 0 transactions inserted/)).toBeVisible();
  await expect(page.getByText(/1 depository row settled broker trades/)).toBeVisible();

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Holdings" })
    .click();
  const hdfc = page.getByRole("row", { name: /HDFC Bank Ltd/ });
  await expect(hdfc).toContainText("3.00");

  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Inbox" })
    .click();
  await page.getByRole("button", { name: /^History \(/ }).click();
  await expect(page.getByRole("row", { name: /a_zerodha_sep\.csv/ })).toContainText("committed");
  await expect(page.getByRole("row", { name: /b_cdsl_sep\.csv/ })).toContainText("committed");
});
