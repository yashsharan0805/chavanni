import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
  disposeServer,
  expect,
  signInWithCreateSession,
  startServer,
  test,
  type AppServer,
} from "./fixtures";
import { addAxeFailures, choose } from "./uiChecks";

let server: AppServer;

const GROWW_CSV = [
  "Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Exchange Order Id,Execution date and time,Order status",
  "Sample Alpha Motors Ltd,SAMPLEALPHA,INE000A01018,BUY,10,12505.00,NSE,GRW-E2E-1,15-04-2025 10:15:00,Executed",
  "Sample Beta Energy Ltd,SAMPLEBETA,INE000A01026,BUY,2,4800.00,NSE,GRW-E2E-2,22-06-2025 11:00:00,Cancelled",
  "",
].join("\n");

const CUSTOM_UNKNOWN_CSV = [
  "Trade Dt,Scrip,ISIN Code,Action,Qty,Rate",
  "15-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,5,250.00",
  "",
].join("\n");

const USER_RECIPE_TOML = [
  "schema_version = 1",
  'id = "e2e_user_csv"',
  'name = "E2E Broker — Custom CSV"',
  'broker = "E2E Broker"',
  'report_name = "Custom CSV"',
  'status = "confirmed"',
  'file_kind = "csv"',
  'kind = "shares_etf"',
  'columns = ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"]',
  'fields = ["date", "name", "isin", "type", "quantity", "price"]',
  'date_order = "dmy"',
  'type_source = "column"',
  "[words]",
  'BUY = "buy"',
  "",
].join("\n");

test.beforeAll(async () => {
  server = await startServer({ dataset: "one_pan" });
});

test.afterAll(async () => {
  if (!server) return;
  try {
    server.assertNoOutside("during the broker recipes browser test");
  } finally {
    await disposeServer(server);
  }
});

async function openSignedIn(page: Page, path: string): Promise<void> {
  await signInWithCreateSession(server, page.context());
  await page.goto(`${server.url}${path}`);
}

test("bundled recipe drop-in import, manual override + contribute modal, Settings toggle & upload, and axe light/dark", async ({
  page,
}) => {
  const axeFailures: string[] = [];

  await openSignedIn(page, "/inbox");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();

  // Seed a current price for INE000A01018 so post-commit refresh makes no external network calls.
  server.runPython([
    "-c",
    [
      "import os, sqlite3",
      "from chavanni.core.clock import today_ist",
      "con = sqlite3.connect(os.path.join(os.environ['CHAVANNI_DATA_DIR'], 'chavanni.db'))",
      "con.execute(\"INSERT OR IGNORE INTO instruments (kind, isin, ticker, exchange, name) VALUES ('equity','INE000A01018','SAMPLEALPHA','NSE','Sample Alpha Motors Ltd')\")",
      "iid = con.execute(\"SELECT id FROM instruments WHERE isin='INE000A01018'\").fetchone()[0]",
      "con.execute(\"INSERT OR REPLACE INTO prices (instrument_id, as_of, source, price, prev_close, currency) VALUES (?,?, 'manual','1250.50', NULL, 'INR')\", (iid, today_ist().isoformat()))",
      "con.commit(); con.close()",
    ].join("\n"),
  ]);

  // 1. Drop-in bundled Groww recipe preview + commit
  await page.locator('input[type="file"]').setInputFiles({
    name: "groww_orders.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(GROWW_CSV),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByText(/Matched recipe:/)).toBeVisible();
  await expect(page.getByText(/Groww — Stocks Order History/)).toBeVisible();
  await expect(page.getByText("Community")).toBeVisible();
  await expect(page.getByRole("button", { name: "Match the columns yourself" })).toBeVisible();

  // Run axe on Inbox recipe preview (light mode)
  await addAxeFailures(page, "inbox-recipe-preview-light", axeFailures);

  // Commit the bundled recipe import
  await page.getByRole("button", { name: /^Commit 1 transaction/ }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();

  // 2. Manual column mapping import -> post-commit "Contribute this format" modal
  await page.locator('input[type="file"]').setInputFiles({
    name: "custom_broker.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CUSTOM_UNKNOWN_CSV),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("button", { name: "Match the columns yourself" })).toBeVisible();
  await page.getByRole("button", { name: "Match the columns yourself" }).click();

  // Answer holding kind + account name in ColumnMappingPanel
  await choose(page.getByLabel(/Kind of holdings/i), "Shares or ETFs");
  await page.getByLabel(/Account name/i).fill("Custom E2E Broker");
  await page.getByRole("button", { name: /Continue to preview/i }).click();
  await expect(page.getByRole("button", { name: /^Commit 1 transaction/ })).toBeEnabled();
  await page.getByRole("button", { name: /^Commit 1 transaction/ }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();

  // Post-commit contribute banner appears for manual mapping
  await expect(page.getByRole("button", { name: "Contribute this format" })).toBeVisible();
  await page.getByRole("button", { name: "Contribute this format" }).click();
  await expect(page.getByRole("dialog", { name: /Contribute this format/i })).toBeVisible();
  await page.getByLabel(/Broker or platform/i).fill("CustomE2E");
  await page.getByLabel(/Report name/i).fill("Equity Trades");
  await page.getByRole("button", { name: /Generate recipe/i }).click();
  await expect(page.getByText("custome2e_equity_trades.toml")).toBeVisible();
  await expect(page.getByText(/Sample Alpha Motors Ltd/)).toBeVisible();
  const modalAxe = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .options({
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    })
    .analyze();
  for (const v of modalAxe.violations.filter(
    (x) => x.impact === "serious" || x.impact === "critical"
  )) {
    axeFailures.push(`contribute-modal-light: axe ${v.impact} ${v.id}`);
  }
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();

  // 3. Settings -> System -> Broker Recipes card: toggle, upload .toml (forced Unverified), remove
  await page.goto(`${server.url}/settings`);
  await page.getByRole("tab", { name: /Sync & Backups/i }).click();
  await expect(page.getByRole("heading", { name: "Broker Recipes" })).toBeVisible();
  await expect(page.getByText("Groww — Stocks Order History")).toBeVisible();

  // Toggle bundled recipe off and back on
  const growwToggle = page.getByRole("switch", { name: /Enable Groww/i });
  await growwToggle.click();
  await expect(growwToggle).toHaveAttribute("aria-checked", "false");
  await growwToggle.click();
  await expect(growwToggle).toHaveAttribute("aria-checked", "true");

  // Upload user .toml recipe -> appears marked Unverified
  await page.locator('input[accept=".toml,text/plain"]').setInputFiles({
    name: "e2e_user_csv.toml",
    mimeType: "text/plain",
    buffer: Buffer.from(USER_RECIPE_TOML),
  });
  await expect(page.getByText("E2E Broker — Custom CSV", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("row", { name: /E2E Broker — Custom CSV/ }).getByText("Unverified")
  ).toBeVisible();

  await addAxeFailures(page, "settings-recipes-light", axeFailures);

  // Switch to dark theme and check axe on Settings -> Broker Recipes
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await addAxeFailures(page, "settings-recipes-dark", axeFailures);

  // Remove user recipe
  await page.getByRole("button", { name: /Remove E2E Broker/i }).click();
  await expect(page.getByText("E2E Broker — Custom CSV", { exact: true })).toBeHidden();

  expect(axeFailures).toEqual([]);
});
