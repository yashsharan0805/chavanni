import path from "node:path";
import fs from "node:fs";
import type { Locator, Page } from "@playwright/test";
import {
  REPO_ROOT,
  disposeServer,
  expect,
  signInWithCreateSession,
  startServer,
  test,
  type AppServer,
} from "./fixtures";
import { ONE_PAN } from "./testData";
import { choose } from "./uiChecks";

/** IST calendar date this many days ago; dates are worked out so no year label is written here. */
function istDaysAgo(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() - days * 86_400_000)
  );
}

const EMPTY_SCREEN_TEXTS = ["Nothing to check yet", "Nothing to look through yet"];

const ZERODHA_SHARE = { isin: "INE002A01018", ticker: "RELIANCE", name: "Reliance Industries Ltd" };
const BONUS_SHARE = {
  account: "E2E-BONUS",
  isin: "INE040A01034",
  ticker: "HDFCBANK",
  name: "HDFC Bank Ltd",
  units: 10,
} as const;

const EPF = "E2E EPF Passbook";
const SHARE = "E2E Payout Share Ltd";
const SGB = "E2E Gold Bond";
const PLOT = "E2E Custom Plot";
const NO_COST = "E2E Unknown Cost Ltd";

let emptyServer: AppServer;
let server: AppServer;

test.beforeAll(async () => {
  emptyServer = await startServer({ dataset: "empty" });
  server = await startServer({ dataset: "one_pan" });
});

test.afterAll(async () => {
  for (const s of [emptyServer, server]) {
    if (!s) continue;
    try {
      s.assertNoOutside("during the audit regression tests");
    } finally {
      await disposeServer(s);
    }
  }
});

async function openSignedIn(target: AppServer, page: Page, urlPath = "/"): Promise<void> {
  await signInWithCreateSession(target, page.context());
  await page.goto(`${target.url}${urlPath}`);
}

async function goTab(page: Page, label: string): Promise<void> {
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: label })
    .click();
}

/** Run SQL-writing Python against the temporary test database only. */
function writeDb(target: AppServer, lines: string[], args: string[] = []): void {
  target.runPython([
    "-c",
    [
      "import os, sqlite3, sys",
      "from chavanni.core.clock import today_ist",
      "con = sqlite3.connect(os.path.join(os.environ['CHAVANNI_DATA_DIR'], 'chavanni.db'))",
      ...lines,
      "con.commit(); con.close()",
    ].join("\n"),
    ...args,
  ]);
}

/** Store the share and today's price, so a refresh after an import needs no outside request. */
function seedPricedShare(
  target: AppServer,
  share: { isin: string; ticker: string; name: string },
  price: string
): void {
  writeDb(
    target,
    [
      "isin, ticker, name, price = sys.argv[1:5]",
      "con.execute(\"INSERT OR IGNORE INTO instruments (kind, isin, ticker, exchange, name) VALUES ('equity', ?, ?, 'NSE', ?)\", (isin, ticker, name))",
      "iid = con.execute('SELECT id FROM instruments WHERE isin = ?', (isin,)).fetchone()[0]",
      "con.execute(\"INSERT OR REPLACE INTO prices (instrument_id, as_of, source, price, prev_close, currency) VALUES (?, ?, 'manual', ?, NULL, 'INR')\", (iid, today_ist().isoformat(), price))",
    ],
    [share.isin, share.ticker, share.name, price]
  );
}

/** Commit a Chavanni CSV the same way the shared fixtures seed theirs. */
function importChavanniCsv(target: AppServer, name: string, rows: string[]): void {
  const file = path.join(target.temp.root, name);
  const header =
    "account,pan,kind,isin,ticker,name,event_type,trade_date,quantity,price,amount,fees";
  fs.writeFileSync(file, [header, ...rows, ""].join("\n"), { mode: 0o600 });
  const out = target.runPython([path.join(REPO_ROOT, "frontend/e2e/seed_data.py"), file]);
  expect(out).toContain(`inserted=${rows.length}`);
}

/** The cell of one row under the given column header of the same table. */
async function cellUnder(row: Locator, header: string): Promise<Locator> {
  await row.waitFor();
  const headers = await row
    .locator("xpath=ancestor::table")
    .getByRole("columnheader")
    .allInnerTexts();
  const index = headers.findIndex((text) => text.trim().toLowerCase().startsWith(header.toLowerCase()));
  if (index < 0) throw new Error(`Column ${header} was not found in ${headers.join(" | ")}`);
  return row.getByRole("cell").nth(index);
}

test("an import after visiting empty Quality and Look-through never shows the old empty pages", async ({
  page,
}) => {
  seedPricedShare(emptyServer, ZERODHA_SHARE, "1200.00");
  await openSignedIn(emptyServer, page);

  // Fill the page cache with the empty answers.
  await goTab(page, "Quality");
  await expect(page.getByText(EMPTY_SCREEN_TEXTS[0])).toBeVisible();
  await goTab(page, "Look-through");
  await expect(page.getByText(EMPTY_SCREEN_TEXTS[1])).toBeVisible();

  await goTab(page, "Inbox");
  const name = "tradebook-E2E-EQ.csv";
  const day = istDaysAgo(40);
  const csv = [
    "symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time",
    `${ZERODHA_SHARE.ticker},${ZERODHA_SHARE.isin},${day},NSE,EQ,EQ,buy,false,3,1000.00,T1,1,${day}T10:00:00`,
    "",
  ].join("\n");
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("heading", { name: `Diff preview: ${name}` })).toBeVisible();
  const panField = page.getByLabel(/^PAN for Zerodha/);
  await panField.first().waitFor();
  if ((await panField.first().evaluate((el) => el.tagName)) === "SELECT") {
    await choose(panField.first(), /Other PAN/);
  }
  await page.locator('input[aria-label^="PAN for Zerodha"]').fill(ONE_PAN.pan);
  const commit = page.getByRole("button", { name: /^Commit 1 transaction/ });
  await expect(commit).toBeEnabled();

  // Hold both answers until the test has looked at each page while it waits.
  const held = { health: 0, look: 0 };
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/data-health*", async (route) => {
    held.health += 1;
    await gate;
    await route.continue().catch(() => {});
  });
  await page.route("**/api/analytics/look-through*", async (route) => {
    held.look += 1;
    await gate;
    await route.continue().catch(() => {});
  });
  // Watch every DOM change from before the commit, so even a one-frame flash is caught.
  await page.evaluate((texts) => {
    const seen: string[] = [];
    (window as unknown as { __staleEmptySeen: string[] }).__staleEmptySeen = seen;
    const check = () => {
      const now = document.querySelector("main")?.textContent ?? "";
      for (const text of texts) if (now.includes(text)) seen.push(text);
    };
    new MutationObserver(check).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, EMPTY_SCREEN_TEXTS);

  await commit.click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();

  await goTab(page, "Quality");
  await expect.poll(() => held.health).toBeGreaterThan(0);
  await expect(page.getByText("Checking data quality, sources, feeds & backups…")).toBeVisible();
  await goTab(page, "Look-through");
  await expect.poll(() => held.look).toBeGreaterThan(0);
  await expect(page.getByText("Computing fund overlap & look-through exposure…")).toBeVisible();

  release();
  await expect(page.locator("main")).toContainText(ZERODHA_SHARE.name);
  await goTab(page, "Quality");
  await expect(page.locator("main")).toContainText("₹3,600");
  expect(
    await page.evaluate(
      () => (window as unknown as { __staleEmptySeen: string[] }).__staleEmptySeen
    )
  ).toEqual([]);
});

test("events without traded units show a dash everywhere and edit without unit fields", async ({
  page,
}) => {
  const acc = (kind: string) => `E2E-${kind},${ONE_PAN.pan}`;
  importChavanniCsv(server, "non-unit-events.csv", [
    `${acc("SHARES")},equity,,E2EDIV,${SHARE},BUY,${istDaysAgo(30)},4,100.00,400.00,0`,
    `${acc("SHARES")},equity,,E2ENOCOST,${NO_COST},TRANSFER_IN,${istDaysAgo(29)},7,0,0,0`,
    `${acc("SHARES")},sgb,,E2ESGB,${SGB},BUY,${istDaysAgo(28)},2,5000.00,10000.00,0`,
    `${acc("CUSTOM")},custom,,,${PLOT},BUY,${istDaysAgo(27)},3,1000.00,3000.00,0`,
    `${acc("EPF")},epf,,,${EPF},CONTRIBUTION,${istDaysAgo(4)},1,1,12000.00,0`,
    `${acc("SHARES")},equity,,E2EDIV,${SHARE},DIVIDEND,${istDaysAgo(3)},1,1,250.00,0`,
    `${acc("SHARES")},sgb,,E2ESGB,${SGB},INTEREST,${istDaysAgo(2)},1,1,125.00,0`,
    `${acc("CUSTOM")},custom,,,${PLOT},VALUATION,${istDaysAgo(1)},3,1500.00,4500.00,0`,
  ]);
  // A share without a price would make a later refresh on this server look for one online.
  server.runPython([
    path.join(REPO_ROOT, "frontend/e2e/seed_prices.py"),
    path.join(server.temp.root, "data", "chavanni.db"),
    "E2EDIV=110.00",
    "E2ENOCOST=50.00",
    "E2ESGB=5500.00",
  ]);
  const nonUnit = [
    { name: EPF, type: "CONTRIBUTION", amount: "12,000", amountLabel: "Contribution amount (₹)" },
    { name: SHARE, type: "DIVIDEND", amount: "250", amountLabel: "Dividend amount (₹)" },
    { name: SGB, type: "INTEREST", amount: "125", amountLabel: "Interest amount (₹)" },
  ];
  const eventRow = (scope: Page | Locator, name: string, type: string) =>
    scope.getByRole("row").filter({ hasText: name }).filter({ hasText: type });
  const notKnownNotice = page.getByText(/does not mark it as known/);

  await openSignedIn(server, page);
  const recent = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Recent activity" }) });
  for (const ev of nonUnit) {
    const row = eventRow(recent, ev.name, ev.type);
    await expect(await cellUnder(row, "Units")).toHaveText("—");
    await expect(await cellUnder(row, "Amount")).toContainText(ev.amount);
  }
  // A custom asset is counted in units, so its stated value keeps them; so does a purchase.
  await expect(await cellUnder(eventRow(recent, PLOT, "VALUATION"), "Units")).toHaveText("3.000");
  await expect(await cellUnder(eventRow(recent, SHARE, "BUY"), "Units")).toHaveText("4.000");

  await goTab(page, "Holdings");
  await page.getByRole("tab", { name: /^Ledger events \(/ }).click();
  for (const ev of nonUnit) {
    const row = eventRow(page, ev.name, ev.type);
    await expect(await cellUnder(row, "Units")).toHaveText("—");
    await expect(await cellUnder(row, "Price")).toHaveText("—");
    await expect(await cellUnder(row, "Amount")).toContainText(ev.amount);
  }
  await expect(await cellUnder(eventRow(page, PLOT, "VALUATION"), "Units")).toHaveText("3.0000");

  const form = page.locator("form").filter({ hasText: "Edit transaction #" });
  const openEdit = async (name: string, type: string) => {
    await eventRow(page, name, type).getByRole("button", { name: /^Edit event / }).click();
    await expect(form).toContainText(name);
  };
  for (const ev of nonUnit) {
    await openEdit(ev.name, ev.type);
    await expect(form.getByLabel(ev.amountLabel, { exact: true })).toBeVisible();
    for (const hidden of ["Units", "Price", "Fees"]) {
      await expect(form.getByLabel(hidden, { exact: true })).toHaveCount(0);
    }
    // Changing the amount must not work out a price from the stored placeholder unit.
    await form.getByLabel(ev.amountLabel, { exact: true }).fill("321");
    await expect(form.getByText(/price/i)).toHaveCount(0);
    await expect(notKnownNotice).toHaveCount(0);
    await form.getByRole("button", { name: "Cancel" }).click();
  }
  await openEdit(PLOT, "VALUATION");
  await expect(form.getByLabel("Units", { exact: true })).toHaveValue(/^3(\.0+)?$/);
  await expect(form.getByLabel("Price", { exact: true })).toHaveCount(0);
  await expect(form.getByLabel("Fees", { exact: true })).toHaveCount(0);
  await expect(notKnownNotice).toHaveCount(0);
  await form.getByRole("button", { name: "Cancel" }).click();
  await openEdit(SHARE, "BUY");
  await expect(notKnownNotice).toHaveCount(0);
  await form.getByRole("button", { name: "Cancel" }).click();
  // The notice still shows where it is true.
  await openEdit(NO_COST, "TRANSFER_IN");
  await expect(notKnownNotice).toBeVisible();
  await form.getByRole("button", { name: "Cancel" }).click();

  // The holding panel follows the same rule in its table and its own edit form.
  await page.getByRole("tab", { name: /^Positions/ }).click();
  for (const ev of nonUnit) {
    await page.getByRole("row").filter({ hasText: ev.name }).first().click();
    const panel = page.getByRole("complementary", { name: ev.name });
    const row = panel.getByRole("row").filter({ hasText: ev.type });
    await expect(await cellUnder(row, "Qty")).toHaveText("—");
    await expect(await cellUnder(row, "Amount")).toContainText(ev.amount);
    await row.getByRole("button", { name: /^Edit transaction / }).click();
    const panelForm = panel.locator("form").filter({ hasText: "Edit transaction #" });
    await expect(panelForm).toBeVisible();
    for (const hidden of ["Units", "Quantity", "Price", "Fees"]) {
      await expect(panelForm.getByLabel(hidden, { exact: true })).toHaveCount(0);
    }
    await expect(notKnownNotice).toHaveCount(0);
    await panel.getByRole("button", { name: "Close panel" }).click();
    await expect(panel).toHaveCount(0);
  }
});

test("the corporate-action proposer adds one bonus to the Inbox, and approve and undo change the units", async ({
  page,
}) => {
  seedPricedShare(server, BONUS_SHARE, "500.00");
  importChavanniCsv(server, "bonus-share.csv", [
    `${BONUS_SHARE.account},${ONE_PAN.pan},equity,${BONUS_SHARE.isin},${BONUS_SHARE.ticker},${BONUS_SHARE.name},BUY,${istDaysAgo(60)},${BONUS_SHARE.units},900.00,9000.00,0`,
  ]);
  const holdingRow = () => page.getByRole("row").filter({ hasText: BONUS_SHARE.name }).first();
  const expectUnits = async (units: string) => {
    await goTab(page, "Holdings");
    await expect(await cellUnder(holdingRow(), "Units")).toContainText(units);
  };

  await openSignedIn(server, page, "/#holdings");
  await holdingRow().waitFor();
  await expectUnits("10.00");

  // The fixtures already switch every scheduled job off; say so explicitly for this feed.
  const off = await page.request.patch(`${server.url}/api/settings/preferences`, {
    headers: { Origin: server.url },
    data: { preferences: { sched_sync_corporate_actions_enabled: "false" } },
  });
  expect(off.ok(), await off.text()).toBe(true);

  await page.goto(`${server.url}/#settings?tab=extensions`);
  const run = page.getByRole("button", { name: "Run proposer now" });
  await run.click();
  await expect(page.getByText(/Corporate-action data sync is off \(0 rows scanned\)/)).toBeVisible();

  writeDb(
    server,
    [
      "isin, symbol, ex_date = sys.argv[1:4]",
      "con.execute(\"INSERT INTO corporate_action_feed (source, exchange, trade_date, ex_date, symbol, series, isin, raw_purpose, event_category, source_file, source_url, fetched_at) VALUES ('nse_pr_bc', 'NSE', ?, ?, ?, 'EQ', ?, 'BONUS 1:1', 'bonus', 'made-up.csv', 'https://example.com/made-up.csv', ?)\", (ex_date, ex_date, symbol, isin, ex_date + 'T14:00:00+00:00'))",
    ],
    [BONUS_SHARE.isin, BONUS_SHARE.ticker, istDaysAgo(5)]
  );
  await run.click();
  await expect(
    page.getByText(/Scanned 1 local corporate-action row: 1 proposal and 0 notices added to Inbox\./)
  ).toBeVisible();
  await run.click();
  await expect(
    page.getByText(/no new corporate actions added \(1 already in Inbox\)/)
  ).toBeVisible();

  await goTab(page, "Inbox");
  await page.getByRole("tab", { name: "To review (1)" }).click();
  const pending = page.getByRole("region", { name: "Pending review items" });
  await expect(pending.getByRole("button")).toHaveCount(1);
  await pending.getByRole("button", { name: new RegExp(`${BONUS_SHARE.name}: Bonus 1:1`) }).click();
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByRole("status").filter({ hasText: /Approved/ })).toBeVisible();
  await expectUnits("20.00");

  await goTab(page, "Inbox");
  await page.getByRole("tab", { name: /^To review/ }).click();
  await page
    .getByRole("region", { name: "Resolved review items" })
    .getByRole("button", { name: new RegExp(`${BONUS_SHARE.name}: Bonus 1:1`) })
    .click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /Undid/ })).toBeVisible();
  await expectUnits("10.00");
});

test("the plugin dialog keeps keyboard focus and closes on Escape", async ({ page }) => {
  await openSignedIn(server, page, "/#settings?tab=extensions");
  const dialog = page.getByRole("dialog");
  const focusInside = () => dialog.evaluate((el) => el.contains(document.activeElement));

  const toggle = page.getByTestId("plugin-toggle-asset_drift").getByRole("switch");
  const preview = page
    .getByTestId("plugin-row-asset_drift")
    .getByRole("button", { name: /Preview on sample data/ });

  for (const opener of [toggle, preview]) {
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    const close = dialog.getByRole("button", { name: "Close", exact: true }).first();
    const last = dialog.getByRole("button").last();
    await expect(close).toBeFocused();
    if (opener === preview) {
      await expect(page.getByTestId("plugin-preview-output")).toBeVisible({ timeout: 15_000 });
    }

    // Shift+Tab from the first control wraps to the last one, and Tab wraps back.
    await page.keyboard.press("Shift+Tab");
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    const stops = await dialog.getByRole("button").count();
    for (let i = 0; i <= stops; i += 1) {
      await page.keyboard.press("Tab");
      expect(await focusInside()).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  await expect(toggle).not.toBeChecked();

  // Finishing the dialog also returns focus to the switch that opened it.
  await toggle.focus();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Enable & run now" }).press("Enter");
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
});

test("changing the Inbox link inside the open app switches tabs", async ({ page }) => {
  await openSignedIn(server, page, "/#inbox?tab=upload");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __samePage?: boolean }).__samePage = true;
  });
  const markers: Record<string, Locator> = {
    alerts: page.getByRole("button", { name: "Phone webhook" }),
    history: page.getByRole("columnheader", { name: /^File/ }),
    review: page.getByText(/Nothing waiting for review|Pending \(\d+\)/),
    upload: page.locator('input[type="file"]'),
  };
  const go = async (tab: string) => {
    await page.evaluate((t) => {
      window.location.hash = `#inbox?tab=${t}`;
    }, tab);
    for (const [name, marker] of Object.entries(markers)) {
      await expect(marker, `${name} while on ${tab}`).toHaveCount(name === tab ? 1 : 0);
    }
    await expect(page).toHaveURL(new RegExp(`#inbox\\?tab=${tab}$`));
  };
  for (const tab of ["alerts", "history", "review", "alerts", "upload"]) await go(tab);

  // From another page the same link opens the Inbox on that tab.
  await goTab(page, "Holdings");
  await go("alerts");
  expect(await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage)).toBe(
    true
  );
});
