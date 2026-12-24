import { expect, signInWithCreateSession, startServer, test, disposeServer, type AppServer } from "./fixtures";
import { choose } from "./uiChecks";

const LIC_CAS_PDF = Buffer.from(
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUg" +
  "L1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAg" +
  "UiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMg" +
  "NSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNh" +
  "ID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggMTcwMCA+PgpzdHJlYW0KQlQgL0YxIDEwIFRmIDQwLjAwIDgwMC4wMCBUZCAo" +
  "Q0FNU0NBU1dTLVNZTlRIRVRJQyBWZXJzaW9uOlYzLjUpIFRqIEVUCkJUIC9GMSAxMiBUZiA0MC4wMCA3ODQuMDAgVGQgKENvbnNv" +
  "bGlkYXRlZCBBY2NvdW50IFN0YXRlbWVudCkgVGogRVQKQlQgL0YxIDkgVGYgNDAuMDAgNzcwLjAwIFRkICgwMS1BcHItMjAyNSBU" +
  "byAzMS1NYXItMjAyNikgVGogRVQKQlQgL0YxIDggVGYgNDAuMDAgNzU2LjAwIFRkIChFbWFpbCBJZDogZmFtaWx5QGV4YW1wbGUu" +
  "Y29tKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA3NDQuMDAgVGQgKEFhcmF2IFNoYXJtYSkgVGogRVQKQlQgL0YxIDggVGYgNDAu" +
  "MDAgNzMyLjAwIFRkICgxMCBTYW1wbGUgUm9hZCwgQmVuZ2FsdXJ1IDU2MDAwMSkgVGogRVQKQlQgL0YxIDggVGYgNDAuMDAgNzIw" +
  "LjAwIFRkIChNb2JpbGU6IDk5OTk5OTk5OTkpIFRqIEVUCkJUIC9GMSA5IFRmIDQwLjAwIDcwMC4wMCBUZCAoTElDIE11dHVhbCBG" +
  "dW5kKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA2ODYuMDAgVGQgKEZvbGlvIE5vOiAzMTA0NzI4ODQzIC8gMCAgIEtZQzogT0sp" +
  "IFRqIEVUCkJUIC9GMSA4IFRmIDQwLjAwIDY3NC4wMCBUZCAoQWFyYXYgU2hhcm1hKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA2" +
  "NjIuMDAgVGQgKExJQzAwMS1MSUMgTUYgRmxleGkgQ2FwIEZ1bmQgLSBEaXJlY3QgUGxhbiAtIEdyb3d0aCAtIElTSU46IElORjc2" +
  "N0swMUFBMTEgXChBZHZpc29yOiBESVJFQ1RcKSBSZWdpc3RyYXIgOiBDQU1TKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA2NDgu" +
  "MDAgVGQgKE9wZW5pbmcgVW5pdCBCYWxhbmNlOiAwLjAwMCkgVGogRVQKQlQgL0YxIDggVGYgNDAuMDAgNjM0LjAwIFRkIChEYXRl" +
  "KSBUaiBFVApCVCAvRjEgOCBUZiAxMTAuMDAgNjM0LjAwIFRkIChUcmFuc2FjdGlvbikgVGogRVQKQlQgL0YxIDggVGYgMzU1LjA0" +
  "IDYzNC4wMCBUZCAoQW1vdW50KSBUaiBFVApCVCAvRjEgOCBUZiA0MTkuMjAgNjM0LjAwIFRkIChVbml0cykgVGogRVQKQlQgL0Yx" +
  "IDggVGYgNDc0LjIwIDYzNC4wMCBUZCAoUHJpY2UpIFRqIEVUCkJUIC9GMSA4IFRmIDUzOC4zNiA2MzQuMDAgVGQgKFVuaXQpIFRq" +
  "IEVUCkJUIC9GMSA4IFRmIDUyNS44OCA2MjQuMDAgVGQgKEJhbGFuY2UpIFRqIEVUCkJUIC9GMSA4IFRmIDQwLjAwIDYxMC4wMCBU" +
  "ZCAoMTAtQXByLTIwMjUpIFRqIEVUCkJUIC9GMSA4IFRmIDExMC4wMCA2MTAuMDAgVGQgKFN5c3RlbWF0aWMgSW52ZXN0bWVudCBQ" +
  "dXJjaGFzZSkgVGogRVQKQlQgL0YxIDggVGYgMzQyLjU2IDYxMC4wMCBUZCAoMTAsMDAwLjAwKSBUaiBFVApCVCAvRjEgOCBUZiA0" +
  "MTAuODggNjEwLjAwIFRkICgxMjUuMDAwKSBUaiBFVApCVCAvRjEgOCBUZiA0NjUuODggNjEwLjAwIFRkICg4MC4wMDAwKSBUaiBF" +
  "VApCVCAvRjEgOCBUZiA1MjUuODggNjEwLjAwIFRkICgxMjUuMDAwKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA1NTguMDAgVGQg" +
  "KENsb3NpbmcgVW5pdCBCYWxhbmNlOiAxMjUuMDAwKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA1NDYuMDAgVGQgKE5BViBvbiAz" +
  "MS1NYXItMjAyNjogSU5SIDg4LjAwMDApIFRqIEVUCkJUIC9GMSA4IFRmIDQwLjAwIDUzNC4wMCBUZCAoVG90YWwgQ29zdCBWYWx1" +
  "ZTogMTAsMDAwLjAwKSBUaiBFVApCVCAvRjEgOCBUZiA0MC4wMCA1MjIuMDAgVGQgKFZhbHVhdGlvbiBvbiAzMS1NYXItMjAyNjog" +
  "SU5SIDExLDAwMC4wMCkgVGogRVQKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAw" +
  "MDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAw" +
  "MDAwMDMxMSAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjIwNjMKJSVFT0YK",
  "base64"
);

const TRADEBOOK = 'symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time\nRELIANCE,INE002A01018,2025-09-10,NSE,EQ,EQ,buy,false,3,1000.00,T1,1,2025-09-10T10:00:00\n';

let server: AppServer;
test.beforeAll(async () => { server = await startServer({ dataset: "default" }); });
test.afterAll(async () => { if (server) await disposeServer(server); });

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("two missing PANs, typed custom PANs, and explicit Preview keep the choices", async ({ page }) => {
  test.setTimeout(120_000);
  const PAN = "AAAAA1111A";
  let previewCalls = 0;
  let holdNextPreview = false;
  let releaseHeldPreview: (() => void) | null = null;
  let commitCalls = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/api/imports/commit")) commitCalls += 1;
  });
  await page.route("**/api/imports/preview", async (route) => {
    previewCalls += 1;
    if (holdNextPreview) {
      holdNextPreview = false;
      await new Promise<void>((resolve) => { releaseHeldPreview = resolve; });
    }
    await route.continue();
  });
  await signInWithCreateSession(server, page.context());
  await page.goto(`${server.url}/inbox`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles([
    { name: "lic_cas.pdf", mimeType: "application/pdf", buffer: LIC_CAS_PDF },
    { name: "tradebook-RM4730.csv", mimeType: "text/csv", buffer: Buffer.from(TRADEBOOK) },
  ]);
  await page.getByRole("button", { name: "Preview 2 files" }).click();
  await expect(page.getByRole("heading", { name: "Batch diff preview: 2 files" })).toBeVisible();
  await expect(page.getByText("Choose a PAN for LIC Mutual Fund · 3104728843/0.")).toBeVisible();
  await expect(page.getByText("Choose a PAN for Zerodha · ZERODHA-RM4730.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Fix 2 missing points first" })).toBeDisabled();

  const selects = page.getByLabel(/^PAN for /);
  await expect(selects).toHaveCount(2);
  await choose(selects.nth(0), /Other PAN/);
  await choose(selects.nth(1), /Other PAN/);
  expect(previewCalls).toBe(2);
  const licInput = page.getByLabel(/^PAN for LIC Mutual Fund/);
  const zerodhaInput = page.getByLabel(/^PAN for Zerodha/);
  await expect(licInput).toBeVisible();
  await expect(zerodhaInput).toBeVisible();

  // Hold the first automatic refresh, keep typing the second PAN while it runs, then tap
  // the disabled Preview button while the refresh is definitely still pending.
  holdNextPreview = true;
  await licInput.focus();
  await licInput.pressSequentially(PAN, { delay: 20 });
  await expect.poll(() => releaseHeldPreview !== null).toBe(true);
  await zerodhaInput.focus();
  await zerodhaInput.pressSequentially(PAN, { delay: 20 });
  await expect(licInput).toHaveValue(PAN);
  await expect(zerodhaInput).toHaveValue(PAN);

  const runningPreview = page.getByRole("button", { name: "Previewing…" });
  await expect(runningPreview).toBeVisible();
  await expect(runningPreview).toBeDisabled();
  await runningPreview.scrollIntoViewIfNeeded();
  const topBox = await runningPreview.boundingBox();
  expect(topBox).not.toBeNull();
  await page.touchscreen.tap(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2);
  releaseHeldPreview!();
  releaseHeldPreview = null;

  // The auto refresh applies the latest snapshot; both choices remain and no commit happens.
  await expect(page.getByRole("button", { name: /^Commit 2 files/ })).toBeEnabled({ timeout: 10_000 });
  await expect(page.getByText("Before you can commit:")).toHaveCount(0);
  expect(commitCalls).toBe(0);
  await expect(licInput).toHaveValue(PAN);
  await expect(zerodhaInput).toHaveValue(PAN);

  // Explicit Preview on an existing batch preserves the entered PANs instead of resetting them.
  await page.getByRole("button", { name: "Preview 2 files" }).click();
  await expect(page.getByRole("button", { name: /^Commit 2 files/ })).toBeEnabled({ timeout: 10_000 });
  await expect(page.getByText("Before you can commit:")).toHaveCount(0);
  await expect(licInput).toHaveValue(PAN);
  await expect(zerodhaInput).toHaveValue(PAN);
  await expect(page.getByText("Fix 2 missing points first")).toHaveCount(0);
  expect(commitCalls).toBe(0);
});
