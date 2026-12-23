import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import {
  AppServer,
  REPO_ROOT,
  applyProxyEnv,
  chavanniCommand,
  createTempEnvironment,
  disposeServer,
  expect,
  freePort,
  removeTempEnvironment,
  startOutsideWatcher,
  test,
  type TempEnvironment,
} from "./fixtures";

type StartWatcher = Awaited<ReturnType<typeof startOutsideWatcher>>;

const DISABLE_SCHEDULER_SCRIPT = [
  "from chavanni.core.config import Config",
  "from chavanni.core.db.connect import connect_rw",
  "from chavanni.core.scheduler import SCHEDULED_JOBS, scheduler_setting_keys",
  "from chavanni.core.settings import set_app_settings",
  "conn = connect_rw(Config.load().db_path)",
  "try:",
  "    set_app_settings(conn, {scheduler_setting_keys(spec)[0]: 'false' for spec in SCHEDULED_JOBS})",
  "finally:",
  "    conn.close()",
].join("\n");

function installBrowserOpenStubs(temp: TempEnvironment): string {
  const binDir = path.join(temp.root, "browser-bin");
  fs.mkdirSync(binDir, { mode: 0o700 });
  const openLog = path.join(temp.root, "opened-handoffs.log");
  fs.writeFileSync(openLog, "", { mode: 0o600 });
  const openStub = [
    "#!/bin/sh",
    'printf \'%s\\n\' "$1" >> "$CHAVANNI_TEST_OPEN_LOG"',
    "exit 0",
    "",
  ].join("\n");
  for (const name of ["open", "xdg-open"]) {
    fs.writeFileSync(path.join(binDir, name), openStub, { mode: 0o755 });
  }
  fs.writeFileSync(
    path.join(binDir, "gio"),
    [
      "#!/bin/sh",
      'if [ "$1" = "open" ]; then printf \'%s\\n\' "$2" >> "$CHAVANNI_TEST_OPEN_LOG"; fi',
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(binDir, "launchctl"),
    [
      "#!/bin/sh",
      'if [ "$1" = "managername" ]; then echo Aqua; fi',
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  temp.env.PATH = `${binDir}${path.delimiter}${temp.env.PATH ?? ""}`;
  temp.env.CHAVANNI_TEST_OPEN_LOG = openLog;
  if (!temp.env.DISPLAY) temp.env.DISPLAY = ":99";
  if (!temp.env.WAYLAND_DISPLAY) temp.env.WAYLAND_DISPLAY = "wayland-test";
  return openLog;
}

function openedUris(openLog: string): string[] {
  if (!fs.existsSync(openLog)) return [];
  return fs
    .readFileSync(openLog, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOpenedUri(
  proc: ChildProcess | null,
  openLog: string,
  server: AppServer,
  index = 0,
  timeoutMs = 20_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lines = openedUris(openLog);
    if (lines.length > index) return lines[index];
    if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
      throw new Error(
        `chavanni start exited before opening a handoff URI (${proc.exitCode}/${proc.signalCode}):\n${server.logText}`
      );
    }
    await delay(50);
  }
  throw new Error(`chavanni start did not open a handoff URI in time:\n${server.logText}`);
}

async function prepareStartEnvironment(
  temp: TempEnvironment,
  watcher: StartWatcher
): Promise<{ openLog: string }> {
  applyProxyEnv(temp.env, watcher);
  const openLog = installBrowserOpenStubs(temp);
  const probe = new AppServer(temp, watcher, "");
  probe.runCli(["migrate", "--yes"]);
  probe.runPython(["-c", DISABLE_SCHEDULER_SCRIPT]);
  if (!fs.existsSync(temp.hooksMarker)) {
    throw new Error("The Python test hooks did not load while preparing the start database.");
  }
  return { openLog };
}

async function launchStart(
  temp: TempEnvironment,
  watcher: StartWatcher,
  openLog: string,
  port: number
): Promise<{ server: AppServer; proc: ChildProcess; url: string; handoffUri: string }> {
  const url = `http://chavanni.localhost:${port}`;
  const { command, args } = chavanniCommand(["start", "--port", String(port)]);
  const proc = spawn(command, args, {
    cwd: REPO_ROOT,
    env: temp.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const server = new AppServer(temp, watcher, url);
  server.attach(proc);
  const handoffUri = await waitForOpenedUri(proc, openLog, server);
  return { server, proc, url, handoffUri };
}

async function openHandoff(
  page: Page,
  handoffUri: string,
  url: string
): Promise<void> {
  await page.goto(handoffUri).catch(() => undefined);
  await page.waitForURL(new URL("/", url).toString(), { timeout: 15_000 });
}

async function startEchoServer(): Promise<{
  url: string;
  requests: IncomingHttpHeaders[];
  close: () => Promise<void>;
}> {
  const requests: IncomingHttpHeaders[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.headers);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ headers: request.headers }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "::", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not start the local echo server.");
  }
  return {
    url: `http://localhost:${address.port}/`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function expectOnboarding(page: Page) {
  return expect(
    page.getByRole("heading", { name: "Start with your statements, or explore sample data" })
  ).toBeVisible({ timeout: 15_000 });
}

async function openSecuritySettings(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Settings" })
    .click();
  await page.getByRole("button", { name: "Security & Secrets" }).click();
}

test("chavanni start signs in automatically, persists on reload, and keeps its cookie off other hosts", async ({
  page,
  context,
}) => {
  const temp = createTempEnvironment();
  const watcher = await startOutsideWatcher();
  let server: AppServer | null = null;
  try {
    const { openLog } = await prepareStartEnvironment(temp, watcher);
    const port = await freePort();
    const launched = await launchStart(temp, watcher, openLog, port);
    server = launched.server;
    const handoffPath = fileURLToPath(launched.handoffUri);
    expect(fs.existsSync(handoffPath)).toBe(true);
    expect(fs.statSync(handoffPath).mode & 0o777).toBe(0o600);

    await openHandoff(page, launched.handoffUri, launched.url);
    await expectOnboarding(page);
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await expect.poll(() => fs.existsSync(handoffPath), { timeout: 5_000 }).toBe(false);

    const cookies = await context.cookies(new URL("/", launched.url).toString());
    const sessionCookie = cookies.find((cookie) => cookie.name === "chavanni_session");
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite).toBe("Strict");

    await page.reload();
    await expectOnboarding(page);
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();

    const other = await startEchoServer();
    try {
      await page.goto(other.url);
      await expect.poll(() => other.requests.length, { timeout: 5_000 }).toBeGreaterThan(0);
      for (const headers of other.requests) {
        expect(headers.cookie ?? "").not.toContain("chavanni_session");
      }
    } finally {
      await other.close();
    }
    server.assertNoOutside("during the first chavanni start test");
  } finally {
    if (server) {
      await disposeServer(server);
    } else {
      await watcher.close();
      removeTempEnvironment(temp);
    }
  }
});

test("optional passkey on chavanni.localhost, recovery key, start-mode sign-out, and reopen", async ({
  page,
  context,
  browser,
}) => {
  const temp = createTempEnvironment();
  const watcher = await startOutsideWatcher();
  let server: AppServer | null = null;
  let freshContext: BrowserContext | null = null;
  try {
    const { openLog } = await prepareStartEnvironment(temp, watcher);
    const port = await freePort();
    const launched = await launchStart(temp, watcher, openLog, port);
    server = launched.server;
    const firstHandoffPath = fileURLToPath(launched.handoffUri);
    expect(fs.existsSync(firstHandoffPath)).toBe(true);
    expect(fs.statSync(firstHandoffPath).mode & 0o777).toBe(0o600);

    await openHandoff(page, launched.handoffUri, launched.url);
    await expectOnboarding(page);
    await expect.poll(() => fs.existsSync(firstHandoffPath), { timeout: 5_000 }).toBe(false);

    await openSecuritySettings(page);
    await expect(page.getByText(/Passkeys are optional in local mode/i)).toBeVisible();
    await expect(
      page.getByText(/A recovery key is created automatically if you add a passkey/i)
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Recovery key" })).toHaveCount(0);
    await expect(
      page.getByText(/No passkeys registered for this address/i)
    ).toBeVisible();

    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    await page.getByRole("button", { name: "Register new passkey" }).click();
    const recoveryNotice = page.getByRole("region", { name: "Recovery key" });
    await expect(recoveryNotice).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("heading", { name: "Passkey registered. Save your recovery key." })
    ).toBeVisible();
    const recoveryText = (await recoveryNotice.textContent()) ?? "";
    expect(recoveryText).toMatch(/[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-/);
    await expect(page.getByRole("row", { name: /Workstation Passkey/ })).toBeVisible();

    // The recovery key is shown once: after a reload only its stored status remains.
    await page.reload();
    await openSecuritySettings(page);
    await expect(page.getByRole("region", { name: "Recovery key" })).toHaveCount(0);
    await expect(page.getByText(/You have an unused recovery key/i)).toBeVisible();
    await expect(page.getByRole("row", { name: /Workstation Passkey/ })).toBeVisible();

    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Unlock your ledger" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Sign in with Passkey/i })).toBeVisible();
    await expect(
      page.getByText("Or reopen Chavanni to sign in automatically")
    ).toBeVisible();
    await expect(page.locator("code", { hasText: "chavanni start" }).first()).toBeVisible();
    const bodyText = (await page.locator("body").textContent()) ?? "";
    expect(bodyText.toLowerCase()).not.toContain("bootstrap");
    expect(bodyText.toLowerCase()).not.toContain("docker compose");
    await expect(page.locator('input[placeholder*="Paste token" i]')).toHaveCount(0);

    await page.getByRole("button", { name: /Sign in with Passkey/i }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible({
      timeout: 15_000,
    });

    const beforeReopen = openedUris(openLog).length;
    const { command, args } = chavanniCommand(["start"]);
    const reopenResult = spawnSync(command, args, {
      cwd: REPO_ROOT,
      env: temp.env,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(reopenResult.status, reopenResult.stderr || reopenResult.stdout).toBe(0);
    expect(reopenResult.stdout).toContain("already running");
    const reopenedUri = await waitForOpenedUri(null, openLog, server, beforeReopen);
    expect(reopenedUri).not.toBe(launched.handoffUri);
    const reopenedPath = fileURLToPath(reopenedUri);
    expect(fs.existsSync(reopenedPath)).toBe(true);
    expect(fs.statSync(reopenedPath).mode & 0o777).toBe(0o600);

    freshContext = await browser.newContext();
    const freshPage = await freshContext.newPage();
    await openHandoff(freshPage, reopenedUri, launched.url);
    await expectOnboarding(freshPage);
    await expect(freshPage.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await expect.poll(() => fs.existsSync(reopenedPath), { timeout: 5_000 }).toBe(false);
    server.assertNoOutside("during the passkey and reopen chavanni start test");
  } finally {
    if (freshContext) await freshContext.close();
    if (server) {
      await disposeServer(server);
    } else {
      await watcher.close();
      removeTempEnvironment(temp);
    }
  }
});
