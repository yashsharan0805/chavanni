import type { Page } from "@playwright/test";
import {
  disposeServer,
  expect,
  signInWithCreateSession,
  startServer,
  test,
  type AppServer,
} from "./fixtures";
import { HOLDING } from "./testData";
import { choose } from "./uiChecks";

let server: AppServer;

test.beforeAll(async () => {
  server = await startServer({ dataset: "default" });
});

test.afterAll(async () => {
  if (!server) return;
  try {
    server.assertNoOutside("during phone layout browser tests");
  } finally {
    await disposeServer(server);
  }
});

async function openApp(page: Page, path: string): Promise<void> {
  await signInWithCreateSession(server, page.context());
  await page.goto(`${server.url}${path}`);
}

test("manual entry says which account the entry went to", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await openApp(page, "/holdings");
  await page.getByRole("button", { name: "Add transaction / asset" }).click();
  const panel = page.getByRole("complementary", { name: "Add manual transaction or asset" });
  await expect(panel).toBeVisible();
  const accountSelect = panel.locator("select").filter({
    has: page.locator("option", { hasText: "Account by name, or a new one" }),
  });
  const zerodha = accountSelect.locator("option", { hasText: "Zerodha" }).first();
  const zerodhaValue = await zerodha.getAttribute("value");
  expect(zerodhaValue).toBeTruthy();
  await accountSelect.selectOption(zerodhaValue as string);
  await panel.getByLabel("Instrument name").fill("Batch 5 Manual Entry Ltd");
  await panel.getByLabel("Price / NAV").fill("100");
  await panel.getByRole("button", { name: "Save transaction" }).click();
  await expect(panel).toHaveCount(0);
  const status = page.getByRole("status").filter({ hasText: /^Saved in / });
  await expect(status).toBeVisible();
  await expect(status).toContainText("Saved in Zerodha · ZRD-AARAV-01");
});

test("adds a fixed deposit from Holdings using a recorded principal amount", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await openApp(page, "/holdings");
  await page.getByRole("button", { name: "Add transaction / asset" }).click();
  const panel = page.getByRole("complementary", { name: "Add manual transaction or asset" });
  await panel.getByLabel("Asset kind").selectOption("fixed_deposit");
  await expect(panel.getByLabel("Event type")).toHaveValue("CONTRIBUTION");
  await expect(panel.getByLabel("Price / NAV")).toHaveCount(0);
  await panel.getByLabel("Instrument name").fill("Example Bank FD Browser Test");
  await panel.getByLabel("Account name (optional)").fill("Example Bank");
  await panel.getByLabel("Trade date").fill("2026-04-10");
  await panel.getByLabel("Principal deposited (₹)").fill("75000");
  await panel.getByRole("button", { name: "Save transaction" }).click();
  await expect(panel).toHaveCount(0);
  const holding = page.getByRole("row", { name: /Example Bank FD Browser Test/ });
  await expect(holding).toContainText("₹75,000");
});

test("NPS charge form asks which account when two hold the scheme", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page, "/holdings");
  const nps = page.getByRole("region", { name: "NPS holdings" });
  await expect(nps).toBeVisible();
  const open = nps.getByRole("button", { name: "Add or manage NPS" });
  if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
  await nps.getByRole("tab", { name: "Charge", exact: true }).click();
  const select = nps.getByLabel("Account") as import("@playwright/test").Locator;
  await expect(select).toBeVisible();
  await expect(select.locator("option", { hasText: "Select account…" })).toHaveCount(1);
  await expect(select).toHaveValue("");
  const save = nps.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await select.selectOption({ index: 1 });
  await expect(save).toBeEnabled();
  await select.focus();
  await page.keyboard.press("Tab");
  await expect(save).toBeFocused();
});

test("at 390px the holding Transactions delete button stays in view without sideways scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/holdings");
  await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
  await page
    .getByTestId("holdings-cards")
    .getByRole("button", { name: `View details for ${HOLDING.name}` })
    .click();
  const panel = page.getByRole("complementary", { name: HOLDING.name });
  await expect(panel).toBeVisible();
  const table = panel.locator('table:has(thead th:has-text("Action"))').first();
  const actionHeader = table.getByRole("columnheader", { name: "Action" });
  await actionHeader.scrollIntoViewIfNeeded();
  const wrapper = table.locator("xpath=..");
  const dims = await wrapper.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth + 1);
  const del = panel.getByRole("button", { name: /^Delete transaction/ }).first();
  await del.scrollIntoViewIfNeeded();
  const box = await wrapper.boundingBox();
  const buttonBox = await del.boundingBox();
  expect(box).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  if (box && buttonBox) {
    expect(buttonBox.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(buttonBox.y).toBeGreaterThanOrEqual(box.y - 1);
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(box.y + box.height + 1);
  }
  const edit = panel.getByRole("button", { name: /^Edit transaction/ }).first();
  for (const button of [edit, del]) {
    const size = await button.boundingBox();
    expect(size).not.toBeNull();
    if (size) {
      expect(size.width).toBeGreaterThanOrEqual(24);
      expect(size.height).toBeGreaterThanOrEqual(24);
    }
  }
});

for (const width of [360, 390]) {
  test(`at ${width}px a long transaction quality badge wraps without overflowing or overlapping Action buttons`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route("**/api/holdings/*", async (route) => {
      if (!/\/api\/holdings\/\d+(?:\?|$)/.test(route.request().url())) {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as {
        events?: Array<{ quality?: Record<string, unknown> | null }>;
      };
      if (body.events && body.events.length > 0) {
        body.events[0].quality = {
          state: "incomplete",
          label: "EPF employee amount missing",
          summary: "EPF employee contribution split is missing.",
          reasons: [
            {
              code: "epf_employee_amount_missing",
              label: "EPF employee amount missing",
              detail: "Enter the employee share so taxable EPF interest can be checked.",
            },
          ],
          link_path: null,
          link_label: null,
        };
      }
      await route.fulfill({
        response,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });
    await openApp(page, "/holdings");
    await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
    await page
      .getByTestId("holdings-cards")
      .getByRole("button", { name: `View details for ${HOLDING.name}` })
      .click();
    const panel = page.getByRole("complementary", { name: HOLDING.name });
    await expect(panel).toBeVisible();
    const table = panel.locator("table.cv-transactions-table").first();
    const badge = table.locator(".cv-quality-badge-label", {
      hasText: /EPF employee amount missing/i,
    });
    await expect(badge).toBeVisible();
    await badge.scrollIntoViewIfNeeded();
    const badgeMetrics = await badge.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      whiteSpace: getComputedStyle(el).whiteSpace,
    }));
    expect(badgeMetrics.whiteSpace).toBe("normal");
    expect(badgeMetrics.scrollWidth).toBeLessThanOrEqual(badgeMetrics.clientWidth + 1);
    const wrapper = table.locator("xpath=..");
    const dims = await wrapper.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth + 1);
    const row = table.locator("tbody tr").first();
    const badgeBox = await badge.boundingBox();
    const editBox = await row.getByRole("button", { name: /^Edit transaction/ }).boundingBox();
    const delBox = await row.getByRole("button", { name: /^Delete transaction/ }).boundingBox();
    const wrapperBox = await wrapper.boundingBox();
    expect(badgeBox).not.toBeNull();
    expect(editBox).not.toBeNull();
    expect(delBox).not.toBeNull();
    expect(wrapperBox).not.toBeNull();
    if (badgeBox && editBox && delBox && wrapperBox) {
      expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(editBox.x + 1);
      expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(delBox.x + 1);
      expect(delBox.x + delBox.width).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width + 1);
    }
  });
}

for (const width of [390, 1280]) test(`Transactions fit at ${width}px for every sample holding`, async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, "/holdings");
  await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
  const holdings = (await page.evaluate(async () => {
    const res = await fetch("/api/holdings");
    return (await res.json()) as Array<{ instrument_id: number; name: string }>;
  })).slice(0, 30);
  expect(holdings.length).toBeGreaterThanOrEqual(5);
  for (const h of holdings) {
    if (width < 1024) {
      await page.getByRole("button", { name: `View details for ${h.name}` }).first().click();
    } else {
      const row = page
        .locator("table.cv-ledger-table tbody tr[tabindex]")
        .filter({ hasText: h.name })
        .first();
      await row.focus();
      await page.keyboard.press("Enter");
    }
    const panel = page.getByRole("complementary", { name: h.name });
    await expect(panel).toBeVisible();
    const table = panel.locator('table:has(thead th:has-text("Action"))').first();
    if (await table.count()) {
      await table.getByRole("columnheader", { name: "Action" }).scrollIntoViewIfNeeded();
      const dims = await table.locator("xpath=..").evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        cells: Array.from(el.querySelectorAll("thead th")).map((th) => ({
          text: th.textContent,
          width: Math.round(th.getBoundingClientRect().width),
        })),
      }));
      expect(dims.scrollWidth, JSON.stringify({ name: h.name, ...dims })).toBeLessThanOrEqual(
        dims.clientWidth + 1
      );
    }
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  }
});

test("resizing across 1500px keeps focus, even in a form field, and Esc returns it to the row", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1500, height: 900 });
  await openApp(page, "/holdings");
  await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
  const table = page
    .locator("table.cv-ledger-table")
    .filter({ has: page.getByRole("columnheader", { name: "Unrealized P&L" }) })
    .first();
  const row = table.locator("tbody tr").first();
  await row.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator("aside.cv-panel-slide");
  await expect(
    panel.getByRole("button", { name: "Add corporate action" })
  ).toBeVisible();
  await panel.getByRole("button", { name: "Add corporate action" }).click();
  const form = panel.getByRole("form", { name: "Add corporate action" });
  const field = form.getByLabel(/^(New shares|New units)( received)?$/).first();
  await field.focus();
  await expect(field).toBeFocused();
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(field).toBeFocused();
  await page.setViewportSize({ width: 1500, height: 900 });
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  expect(await row.evaluate((el) => el === document.activeElement)).toBe(true);
});

test("opening a second row with the keyboard and pressing Esc returns focus to the second row", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openApp(page, "/holdings");
  await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
  const table = page
    .locator("table.cv-ledger-table")
    .filter({ has: page.getByRole("columnheader", { name: "Unrealized P&L" }) })
    .first();
  const rows = table.locator("tbody tr");
  expect(await rows.count()).toBeGreaterThan(1);
  const first = rows.nth(0);
  const second = rows.nth(1);
  const secondName =
    (await second.locator("td").first().locator("span.truncate").first().textContent())?.trim() ||
    "";
  await first.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("complementary", { name: secondName });
  await expect(
    page.getByRole("complementary").filter({ has: page.getByRole("button", { name: "Add corporate action" }) })
  ).toBeVisible();
  await second.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  expect(await second.evaluate((el) => el === document.activeElement)).toBe(true);
});

test("phone holdings card keeps long names whole beside Locked and shows one search count", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const longName = "Suryodaya Pension Fund NPS Scheme Equity Tier One Long Name";
  await page.route("**/api/holdings*", async (route) => {
    const response = await route.fetch();
    const url = route.request().url();
    if (/\/api\/holdings(\?|$)/.test(url)) {
      const body = (await response.json()) as Array<Record<string, unknown>>;
      const nps = body.find(
        (h) =>
          h.kind === "nps" &&
          (h.nps_details as { tier?: string; locked?: boolean } | undefined)?.tier === "I"
      );
      if (nps) {
        nps.name = longName;
        nps.quality = {
          state: "incomplete",
          label: "Holding period not verified",
          note: "Holding period not verified yet.",
          reasons: [
            {
              code: "holding_period_unverified",
              label: "Holding period not verified",
              note: "Holding period not verified yet.",
            },
          ],
        };
      }
      await route.fulfill({ response, json: body });
      return;
    }
    await route.fulfill({ response });
  });
  await openApp(page, "/holdings");
  await expect(page.getByRole("tab", { name: /Positions \(/ })).toBeVisible();
  const cards = page.getByTestId("holdings-cards");
  const card = cards.locator("article").filter({ hasText: longName }).first();
  await expect(card).toBeVisible();
  await expect(card.getByText("Locked")).toBeVisible();
  await expect(card.getByText("Holding period not verified")).toBeVisible();
  const title = card.locator("div.font-semibold").filter({ hasText: longName }).first();
  const brokenWords = await title.evaluate((el, name) => {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if (node.textContent && node.textContent.includes(name)) nodes.push(node as Text);
      node = walker.nextNode();
    }
    const textNode = nodes[0];
    if (!textNode) return ["<missing title text>"];
    const text = textNode.textContent || "";
    const broken: string[] = [];
    const range = document.createRange();
    for (const match of text.matchAll(/\S+/g)) {
      const start = match.index ?? 0;
      range.setStart(textNode, start);
      range.setEnd(textNode, start + match[0].length);
      const tops = new Set(
        Array.from(range.getClientRects())
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => Math.round(r.top))
      );
      if (tops.size > 1) broken.push(match[0]);
    }
    return broken;
  }, longName);
  expect(brokenWords).toEqual([]);
  await page.getByPlaceholder("Filter rows…").fill("Long Name");
  await expect(cards.locator("article")).toHaveCount(1);
  await expect(page.getByText(/of \d+ holdings/)).toHaveCount(1);
  await expect(cards.getByText(/^1 of \d+ holdings$/)).toBeVisible();
  await expect(page.getByText(/^Showing \d+ of \d+$/)).toBeHidden();
});

test("adds a fixed deposit, updates its details, records interest, and imports a rolling CSV", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page, "/holdings");
  const name = "Example Bank FD Rolling";
  const manualPanel = page.getByRole("complementary", { name: "Add manual transaction or asset" });
  await page.getByRole("button", { name: "Add transaction / asset" }).click();
  await manualPanel.getByLabel("Asset kind").selectOption("fixed_deposit");
  await manualPanel.getByLabel("Instrument name").fill(name);
  const owner = await manualPanel.getByLabel("Owner PAN").inputValue();
  await manualPanel.getByLabel("Account name (optional)").fill("Example Rolling Bank");
  await manualPanel.getByLabel("Trade date").fill("2026-04-10");
  await manualPanel.getByLabel("Principal deposited").fill("20000");
  await manualPanel.getByRole("button", { name: "Save transaction" }).click();
  await expect(manualPanel).toHaveCount(0);

  await page.getByRole("row", { name: new RegExp(name) }).click();
  const fd = page.getByRole("region", { name: /Fixed deposit details.*Example Rolling Bank/ });
  await fd.getByRole("button", { name: "Edit FD details" }).click();
  await fd.getByLabel(/FD account or receipt reference/).fill("FD-0042");
  await fd.getByLabel(/Annual rate/).fill("7.25");
  await fd.getByLabel(/Maturity/).fill("2029-04-10");
  await fd.getByRole("button", { name: "Save FD details" }).click();
  await expect(fd).toContainText("••••0042");
  await expect(fd).toContainText("7.25%");

  await fd.getByRole("button", { name: "Record FD transaction" }).click();
  await manualPanel.getByLabel("Event type").selectOption("INTEREST");
  await manualPanel.getByLabel("Trade date").fill("2026-06-10");
  await manualPanel.getByLabel("Interest credited to the deposit").fill("200");
  await manualPanel.getByRole("button", { name: "Save transaction" }).click();
  await expect(manualPanel).toHaveCount(0);

  await page.getByRole("row", { name: new RegExp(name) }).click();
  await expect(fd).toContainText("₹20,200.00");
  await page.keyboard.press("Escape");
  await expect(fd).toHaveCount(0);

  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Inbox" }).click();
  const csv = [
    "account,pan,kind,name,event_type,trade_date,amount,fd_reference",
    `Example Rolling Bank,${owner},fixed_deposit,${name},CONTRIBUTION,2026-04-10,20000,FD-0042`,
    `Example Rolling Bank,${owner},fixed_deposit,${name},INTEREST,2026-06-10,200,FD-0042`,
    `Example Rolling Bank,${owner},fixed_deposit,${name},INTEREST,2026-07-10,210,FD-0042`,
    "",
  ].join("\n");
  await page.locator('input[type="file"]').setInputFiles({
    name: "rolling-deposit.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("heading", { name: "Diff preview: rolling-deposit.csv" })).toBeVisible();
  await page.getByRole("button", { name: "Commit 1 transaction", exact: true }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Holdings" }).click();
  await expect(page.getByRole("row", { name: /Example Bank FD Rolling.*0042/ })).toContainText("₹20,410");
  await expect(page.getByText(/Current Value includes fixed-deposit snapshot balances/)).toHaveCount(0);
});

test("imports an FD snapshot from the shared template and opens it in Fixed/Gold", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/#inbox?tab=upload");
  await choose(page.getByLabel("Format override"), "Chavanni Universal CSV");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV template" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("chavanni_import_template.csv");
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const [header, ...examples] = Buffer.concat(chunks).toString("utf8").trimEnd().split("\n");
  const columns = header.split(",");
  const snapshot = examples.find((row) => row.includes(",VALUATION,"));
  expect(snapshot).toBeTruthy();

  const values: Record<string, string> = {
    pan: HOLDING.pan, account: "Example Snapshot Bank", name: "Example Statement FD",
    amount: "10108.32", fd_reference: "FD-SNAPSHOT-0128",
  };
  const csv = [header, snapshot!.split(",").map((value, i) => values[columns[i]] ?? value).join(",")].join("\n");
  await page.locator('input[type="file"]').setInputFiles({
    name: "fd-snapshot.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("heading", { name: "Diff preview: fd-snapshot.csv" })).toBeVisible();
  await page.getByRole("button", { name: "Commit 1 transaction", exact: true }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();

  await page.goto(`${server.url}/#holdings`);
  await page.getByRole("banner").getByRole("button", { name: "Fixed/Gold", exact: true }).click();
  await expect(page.getByText(/Current Value includes fixed-deposit snapshot balances/)).toContainText(
    "Invested and Unrealized P&L exclude them"
  );
  await page.getByRole("row", { name: /Example Statement FD/ }).click();
  const fd = page.getByRole("region", { name: /Fixed deposit details.*Example Snapshot Bank/ });
  await expect(fd).toContainText("Bank snapshot as of 2026-04-10");
  await expect(fd).toContainText("₹10,108.32");
  await expect(fd.getByRole("button", { name: /Edit FD details|Record FD transaction/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Balance snapshots (1)" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Edit transaction/ })).toBeDisabled();
});

test("records interest, reviews a split, and imports an updated fixed deposit CSV", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page, "/holdings");
  const name = "Example Bank FD Split";
  let owner = "";
  const manualPanel = page.getByRole("complementary", { name: "Add manual transaction or asset" });
  for (const [date, amount] of [["2026-04-10", "10000"], ["2026-05-10", "20000"]]) {
    await page.getByRole("button", { name: "Add transaction / asset" }).click();
    await manualPanel.getByLabel("Asset kind").selectOption("fixed_deposit");
    await manualPanel.getByLabel("Instrument name").fill(name);
    owner = await manualPanel.getByLabel("Owner PAN").inputValue();
    await manualPanel.getByLabel("Account name (optional)").fill("Example Split Bank");
    await manualPanel.getByLabel("Trade date").fill(date);
    await manualPanel.getByLabel("Principal deposited").fill(amount);
    await manualPanel.getByRole("button", { name: "Save transaction" }).click();
    await expect(manualPanel).toHaveCount(0);
  }

  await page.getByRole("row", { name: new RegExp(name) }).click();
  const fd = page.getByRole("region", { name: /Fixed deposit details.*Example Split Bank/ });
  await fd.getByRole("button", { name: "Edit FD details" }).click();
  await fd.getByLabel(/FD account or receipt reference/).fill("FD-0001");
  await fd.getByLabel(/Annual rate/).fill("7.25");
  await fd.getByLabel(/Maturity/).fill("2029-04-10");
  await fd.getByRole("button", { name: "Save FD details" }).click();
  await expect(fd).toContainText("••••0001");
  await expect(fd).toContainText("7.25%");

  await fd.getByRole("button", { name: "Record FD transaction" }).click();
  await manualPanel.getByLabel("Event type").selectOption("INTEREST");
  await manualPanel.getByLabel("Trade date").fill("2026-06-10");
  await manualPanel.getByLabel("Interest credited to the deposit").fill("200");
  await manualPanel.getByRole("button", { name: "Save transaction" }).click();
  await expect(manualPanel).toHaveCount(0);

  await page.getByRole("row", { name: new RegExp(name) }).click();
  await expect(fd).toContainText("₹30,200.00");
  await fd.getByRole("button", { name: "Assign transactions" }).click();
  await fd.getByLabel(/FD account or receipt reference/).fill("FD-0042");
  await fd.getByRole("checkbox", { name: /2026-05-10.*CONTRIBUTION/ }).check();
  await fd.getByRole("checkbox", { name: /2026-06-10.*INTEREST/ }).check();
  await fd.getByRole("button", { name: "Review split" }).click();
  await expect(fd.getByRole("status")).toContainText("2 move to the new deposit.");
  await fd.getByRole("button", { name: "Confirm split" }).click();
  await expect(fd).toContainText("••••0042");
  await expect(fd).toContainText("₹20,200.00");
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(fd).toHaveCount(0);

  await page.goto(`${server.url}/#inbox?tab=upload`);
  const csv = [
    "account,pan,kind,name,event_type,trade_date,amount,fd_reference",
    `Example Split Bank,${owner},fixed_deposit,${name},CONTRIBUTION,2026-05-10,20000,FD-0042`,
    `Example Split Bank,${owner},fixed_deposit,${name},INTEREST,2026-06-10,200,FD-0042`,
    `Example Split Bank,${owner},fixed_deposit,${name},INTEREST,2026-07-10,210,FD-0042`,
    "",
  ].join("\n");
  await page.locator('input[type="file"]').setInputFiles({
    name: "rolling-deposit.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("heading", { name: "Diff preview: rolling-deposit.csv" })).toBeVisible();
  await page.getByRole("button", { name: "Commit 1 transaction", exact: true }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Holdings" }).click();
  await expect(page.getByRole("row", { name: /Example Bank FD Split.*0042/ })).toContainText("₹20,410");
});

for (const width of [390, 800, 1440]) {
  test(`opens Bank accounts from the top bar at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let finishOverview = () => {};
    const overviewPending = new Promise<void>((resolve) => { finishOverview = resolve; });
    await page.route("**/api/overview?*", async (route) => {
      await overviewPending;
      await route.continue();
    });
    const header = page.getByRole("banner");
    const assetTypes = header.getByRole("group", { name: "Asset type" });
    const bankShortcut = assetTypes.getByRole("button", { name: "Bank accounts", exact: true });
    try {
      await openApp(page, "/");
      await expect(assetTypes).toHaveAttribute("aria-busy", "true");
      await expect(bankShortcut).toBeVisible();
      const shortcutBox = (await bankShortcut.boundingBox())!;
      const searchBox = (await header.getByRole("button", { name: /open quick jump/ }).boundingBox())!;
      expect(shortcutBox.x + shortcutBox.width).toBeLessThanOrEqual(width);
      if (width < 1280) {
        expect(shortcutBox.y).toBeGreaterThan(searchBox.y + searchBox.height);
      } else {
        expect(shortcutBox.x + shortcutBox.width).toBeLessThanOrEqual(searchBox.x);
      }
    } finally {
      finishOverview();
    }

    await expect(assetTypes).not.toHaveAttribute("aria-busy", "true");
    await bankShortcut.click();
    await expect(page).toHaveURL(/#holdings\?view=bank$/);
    const bank = page.getByRole("region", { name: "Bank accounts", exact: true });
    await expect(bank.getByRole("heading", { name: "Fixed deposits" })).toBeVisible();
    await expect(bank.getByRole("heading", { name: "Savings accounts" })).toBeVisible();
    await expect(bankShortcut).toHaveAttribute("aria-pressed", "true");

    await page.reload();
    await expect(bank.getByRole("heading", { name: "Savings accounts" })).toBeVisible();
    await expect(bankShortcut).toHaveAttribute("aria-pressed", "true");
    await header.getByRole("button", { name: "Fixed/Gold", exact: true }).click();
    await expect(bank).toHaveCount(0);
    await expect(bankShortcut).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("tab", { name: /^Positions/ })).toHaveAttribute("aria-selected", "true");
  });
}

test("uses the bank tab to enter savings and upload a dated FD balance", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/holdings");
  await page.getByRole("banner").getByRole("button", { name: "Bank accounts", exact: true }).click();
  const bank = page.getByRole("region", { name: "Bank accounts", exact: true });
  await bank.getByRole("button", { name: "Add savings transaction" }).click();
  const panel = page.getByRole("complementary", { name: "Add manual transaction or asset" });
  await expect(panel.getByLabel("Asset kind")).toHaveValue("savings_account");
  const owner = await panel.getByLabel("Owner PAN").inputValue();
  await panel.getByLabel("Instrument name").fill("Browser Savings");
  await panel.getByLabel("Account name (optional)").fill("Browser Bank");
  await panel.getByLabel("Trade date").fill("2026-04-10");
  await panel.getByLabel("Deposit amount").fill("505.63");
  await panel.getByRole("button", { name: "Save transaction" }).click();
  const savings = bank.getByRole("article").filter({ hasText: "Browser Savings" });
  await expect(savings).toContainText("505.63");
  await bank.getByRole("button", { name: "Detailed", exact: true }).click();
  await expect(savings).toContainText("Deposits recorded");
  await savings.getByRole("button", { name: "Record transaction" }).click();
  await expect(panel.getByLabel("Instrument name")).toHaveValue("Browser Savings");
  await panel.getByLabel("Event type").selectOption("INTEREST");
  await panel.getByLabel("Trade date").fill("2026-05-13");
  await panel.getByLabel("Interest amount").fill("1.28");
  await panel.getByRole("button", { name: "Save transaction" }).click();
  await expect(savings).toContainText("506.91");
  await bank.getByRole("button", { name: "Upload FD summary" }).click();
  await expect(page.getByLabel("Format override")).toContainText("Chavanni Universal CSV");
  await expect(page.getByLabel("CAS PDF password", { exact: false })).toHaveCount(0);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV template" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("chavanni_import_template.csv");
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const [header, ...examples] = Buffer.concat(chunks).toString("utf8").trimEnd().split("\n");
  const headings = header.split(",");
  const snapshot = examples.find((row) => row.includes(",VALUATION,"));
  expect(snapshot).toBeTruthy();
  const fixture: Record<string, string> = {
    account: "Browser Bank", pan: owner, name: "Browser Snapshot", trade_date: "2026-05-15",
    amount: "1108.32", fd_reference: "FD-0128",
  };
  const csv = [header, snapshot!.split(",").map((value, i) => fixture[headings[i]] ?? value).join(",")].join("\n");
  await page.locator('input[type="file"]').setInputFiles({
    name: "fd-snapshot.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Preview diff" }).click();
  await expect(page.getByRole("heading", { name: "Diff preview: fd-snapshot.csv" })).toBeVisible();
  await page.getByRole("button", { name: "Commit 1 transaction", exact: true }).click();
  await expect(page.getByText(/Committed 1 file: 1 transaction inserted/)).toBeVisible();
  await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Holdings" }).click();
  await page.getByRole("main").getByRole("tab", { name: "Bank accounts", exact: true }).click();
  const fd = bank.getByRole("article").filter({ hasText: "Browser Snapshot" });
  await expect(fd).toContainText("Bank balance as of 2026-05-15");
  await expect(fd).toContainText("1,108.32");
  await bank.getByRole("button", { name: "Detailed", exact: true }).click();
  await expect(fd).toContainText("Projected maturity value");
  await expect(fd.getByText("Interest credited", { exact: true })).toHaveCount(0);
  await fd.getByRole("button", { name: "View snapshots" }).click();
  const deposit = page.getByRole("region", { name: /Fixed deposit details.*Browser Bank/ });
  await expect(deposit).toContainText("Bank snapshot as of 2026-05-15");
  await expect(deposit.getByRole("button", { name: "Record FD transaction" })).toHaveCount(0);
});
