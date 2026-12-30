import type { Browser, Page, Request } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, signInAsHost } from "./support/game";
import { seedTable } from "./support/seed";

// E9/E11 (LLD 7 sections 6.4 and 11.2): the precached shell loads offline with a cached view, commands stay disabled
// until a server answer, a reconnect enables them, and two tabs on one seat submit one card.
test.slow();

type CdpTarget = { targetId: string; type: string; url: string };
type CdpMessage = {
  id?: number;
  error?: { message?: string };
  method?: string;
  params?: {
    exceptionDetails?: { text?: string; exception?: { description?: string } };
    type?: string;
    args?: Array<{ value?: unknown; description?: string }>;
    entry?: { level?: string; text?: string };
  };
};
type WorkerMonitor = { failures: () => string[]; workers: () => number; stop: () => Promise<void> };

/**
 * Captures service-worker target warnings, console errors and uncaught exceptions through CDP. Playwright's page
 * `console` and `weberror` events do not surface work inside the worker, so the worker's "FetchEvent ... network error
 * response" warning and "Uncaught (in promise) TypeError: Failed to fetch" only appear on the worker target itself.
 */
async function watchServiceWorker(browser: Browser): Promise<WorkerMonitor> {
  const cdp = await browser.newBrowserCDPSession();
  const failures: string[] = [];
  const attached = new Set<string>();
  const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  let nextId = 1;
  let workers = 0;
  const onMessage = (event: { sessionId?: string; message?: string }) => {
    if (!event.message) return;
    try {
      const parsed = JSON.parse(event.message) as CdpMessage;
      if (parsed.id !== undefined) {
        const key = `${event.sessionId ?? ""}:${parsed.id}`;
        const waiter = pending.get(key);
        if (waiter) {
          pending.delete(key);
          if (parsed.error) waiter.reject(new Error(parsed.error.message ?? "CDP command failed"));
          else waiter.resolve();
        }
        return;
      }
      if (parsed.method === "Runtime.exceptionThrown") {
        const details = parsed.params?.exceptionDetails;
        failures.push(`worker exception: ${details?.exception?.description ?? details?.text ?? "unknown"}`);
      } else if (parsed.method === "Runtime.consoleAPICalled") {
        const type = parsed.params?.type;
        if (type === "error" || type === "warning" || type === "assert") {
          const text = (parsed.params?.args ?? []).map((arg) => String(arg.value ?? arg.description ?? "")).join(" ");
          failures.push(`worker console ${type}: ${text}`);
        }
      } else if (parsed.method === "Log.entryAdded") {
        const entry = parsed.params?.entry;
        if (entry?.level === "error" || entry?.level === "warning") failures.push(`worker log ${entry.level}: ${entry.text ?? ""}`);
      }
    } catch {
      // Ignore CDP messages that are not JSON control payloads.
    }
  };
  const sendCommand = (sessionId: string, method: string) =>
    new Promise<void>((resolve, reject) => {
      const id = nextId++;
      const key = `${sessionId}:${id}`;
      pending.set(key, { resolve, reject });
      cdp
        .send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method }) })
        .catch((error: unknown) => {
          pending.delete(key);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
  const attach = async (target: CdpTarget) => {
    if (target.type !== "service_worker" || !target.url.endsWith("/sw.js") || attached.has(target.targetId)) return;
    attached.add(target.targetId);
    try {
      const session = (await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false })) as unknown as { sessionId: string };
      await sendCommand(session.sessionId, "Runtime.enable");
      await sendCommand(session.sessionId, "Log.enable");
      await sendCommand(session.sessionId, "Runtime.runIfWaitingForDebugger");
      workers += 1;
    } catch (error) {
      failures.push(`could not enable service-worker monitor: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const onCreated = (event: { targetInfo?: CdpTarget }) => {
    if (event.targetInfo) void attach(event.targetInfo);
  };
  cdp.on("Target.targetCreated", onCreated);
  cdp.on("Target.receivedMessageFromTarget", onMessage);
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const known = (await cdp.send("Target.getTargets")) as unknown as { targetInfos: CdpTarget[] };
  for (const target of known.targetInfos) await attach(target);
  return {
    failures: () => [...failures],
    workers: () => workers,
    stop: async () => {
      cdp.off("Target.targetCreated", onCreated);
      cdp.off("Target.receivedMessageFromTarget", onMessage);
      for (const waiter of pending.values()) waiter.reject(new Error("service-worker monitor stopped"));
      pending.clear();
      await cdp.detach().catch(() => undefined);
    },
  };
}

function watchPageErrors(page: Page, errors: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
}

/**
 * The offline paths deliberately drop the network. Chromium logs each failed resource (`net::ERR_INTERNET_DISCONNECTED`
 * or `net::ERR_FAILED`), and Firestore logs its one-time offline warning while it serves the cached view. Those are the
 * only page console errors allowed; any sw.js message, uncaught TypeError/FetchEvent warning or other error fails.
 */
const OFFLINE_CONSOLE_ALLOWLIST = [
  "Failed to load resource: net::ERR_INTERNET_DISCONNECTED",
  "Failed to load resource: net::ERR_FAILED",
] as const;
/** The failure tests deliberately receive the 503 response; Chromium logs that failed resource by status. */
const EXPECTED_503_RESOURCE = "Failed to load resource: the server responded with a status of 503 (Service Unavailable)";
const firestoreOfflineWarning = (text: string): boolean =>
  /^\[\d{4}-\d{2}-\d{2}T[^\]]+\]\s+@firebase\/firestore: Firestore \([^)]+\): Could not reach Cloud Firestore backend\. Connection failed \d+ times\./.test(text);
const unexpectedConsoleErrors = (errors: string[], allowExpected503 = false): string[] =>
  errors.filter((text) => !(OFFLINE_CONSOLE_ALLOWLIST as readonly string[]).includes(text) && !(allowExpected503 && text === EXPECTED_503_RESOURCE) && !firestoreOfflineWarning(text));

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);
const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);
async function pollScreen(pages: Page[], name: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await visible(p, `[data-screen="${name}"]`)) return (found = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  return found!;
}

async function writeAll(page: Page): Promise<void> {
  await expect(screen(page, "write")).toBeVisible();
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(`Red card ${i}`);
  }
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

test("offline navigation without the cached shell gets the clean 503 HTML response and no worker failure", async ({ page, browser }, testInfo) => {
  onlyInProject(testInfo, "desktop", "offline shell and worker failure checks are viewport-neutral");
  const worker = await watchServiceWorker(browser);
  const consoleErrors: string[] = [];
  watchPageErrors(page, consoleErrors);
  try {
    await signInAsHost(page);
    const game = await createGame(page, "Maya");
    const gamePath = new URL(game.invite).pathname;
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => worker.workers(), { timeout: 10_000 }).toBeGreaterThan(0);
    expect(await page.evaluate(() => caches.delete("dc-shell-v1"))).toBe(true);
    await page.context().setOffline(true);

    let navError: string | null = null;
    const response = await page.goto(gamePath).catch((error: unknown) => {
      navError = error instanceof Error ? error.message : String(error);
      return null;
    });
    await page.waitForTimeout(100);
    expect.soft(navError, "offline navigation error").toBeNull();
    expect.soft(response, "offline navigation response").not.toBeNull();
    if (response) {
      expect.soft(response.status()).toBe(503);
      expect.soft(response.headers()["content-type"]).toBe("text/html; charset=utf-8");
      expect.soft(response.headers()["cache-control"]).toBe("no-store");
      const body = await response.text();
      expect.soft(body).toContain("You're offline");
      expect.soft(body).not.toContain(game.gameId);
      expect.soft(body).not.toContain("<script");
    }
    expect.soft(worker.failures(), "service-worker rejections or network-error warnings").toEqual([]);
    expect.soft(unexpectedConsoleErrors(consoleErrors, true), "page console errors outside the offline allowlist").toEqual([]);
  } finally {
    await worker.stop();
  }
});

test("offline fetch of an uncached path gets 503 without a worker rejection or a sw.js console error", async ({ page, browser }, testInfo) => {
  onlyInProject(testInfo, "desktop", "offline fetch and worker failure checks are viewport-neutral");
  const worker = await watchServiceWorker(browser);
  const consoleErrors: string[] = [];
  watchPageErrors(page, consoleErrors);
  try {
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => worker.workers(), { timeout: 10_000 }).toBeGreaterThan(0);
    await page.context().setOffline(true);

    const probe = await page.evaluate(async () => {
      try {
        const response = await fetch("/not-precached-probe");
        return { status: response.status, ok: response.ok, statusText: response.statusText, body: await response.text() };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    });
    await page.waitForTimeout(100);
    expect.soft(probe, "offline non-navigation fetch response").toEqual({
      status: 503,
      ok: false,
      statusText: "Service Unavailable",
      body: "",
    });
    expect.soft(worker.failures(), "service-worker rejections or warnings").toEqual([]);
    expect.soft(unexpectedConsoleErrors(consoleErrors, true), "page console errors outside the offline allowlist").toEqual([]);
  } finally {
    await worker.stop();
  }
});

test("the precached shell paints the cached view offline, and reconnect enables commands", async ({ page, device, browser }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the offline shell and reconnect flow are viewport-neutral");
  const worker = await watchServiceWorker(browser);
  const consoleErrors: string[] = [];
  watchPageErrors(page, consoleErrors);
  // The client writes nothing to Firestore directly, so no page may ever send a commit, server reads included.
  const commits: string[] = [];
  const watchCommits = (p: Page) =>
    p.on("request", (request) => {
      if (request.url().includes("/documents:commit")) commits.push(request.url());
    });
  watchCommits(page);
  try {
    const table = await seedTable(page, device, {
      seats: 3,
      target: 2,
      prepare: (p, name) => {
        if (name === "Maya") return;
        watchPageErrors(p, consoleErrors);
        watchCommits(p);
      },
    });
    const game = table.game;
    const ana = table.pageOf("Ana");
    const sam = table.pageOf("Sam");
    await page.getByRole("button", { name: "Start game" }).click();

    // A dirty draft typed before the connection drops: the online event must flush it to the server, so a reload with the
    // local mirror removed still shows the text.
    await expect(screen(ana, "write")).toBeVisible();
    await ana.getByRole("textbox", { name: "Red card 1", exact: true }).fill("Offline draft");
    await ana.context().setOffline(true);
    await ana.waitForTimeout(2_000);
    await ana.context().setOffline(false);
    await ana.waitForTimeout(2_000);
    await ana.evaluate((gameId) => localStorage.removeItem(`dc.draft.${gameId}`), game.gameId);
    await ana.reload();
    await expect(screen(ana, "write")).toBeVisible({ timeout: 30_000 });
    await expect(ana.getByRole("textbox", { name: "Red card 1", exact: true })).toHaveValue("Offline draft", { timeout: 30_000 });

    for (const p of [page, ana, sam]) await writeAll(p);
    // Either joiner may be the round's judge: the offline proof uses whichever one is on the hand screen.
    const hand = await pollScreen([ana, sam], "hand");
    await hand.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => worker.workers(), { timeout: 10_000 }).toBeGreaterThanOrEqual(3);

    const offline = hand.context();
    await offline.setOffline(true);
    await hand.reload();
    // The worker serves the shell; Firestore's cache paints the last view, with every command disabled until a server answer.
    await expect(screen(hand, "hand")).toBeVisible({ timeout: 30_000 });
    await expect(hand.getByText(/Saved copy|Offline/)).toBeVisible({ timeout: 30_000 });
    await expect(screen(hand, "hand").locator('[role="radio"]').first()).toBeDisabled();
    await expect(hand.getByRole("button", { name: "Play a card" })).toBeDisabled();

    await offline.setOffline(false);
    await expect(screen(hand, "hand").locator('[role="radio"]').first()).toBeEnabled({ timeout: 30_000 });
    await screen(hand, "hand").locator('[role="radio"]').first().click();
    const play = hand.getByRole("button", { name: /^Play "/ });
    await expect(play).toBeEnabled({ timeout: 30_000 });

    // Hold the command across a second offline window: the first request fails offline, and `client.online()` resumes it
    // with the same key after the connection returns.
    let firstCommand = true;
    await hand.route("**/command", async (route) => {
      if (firstCommand) {
        firstCommand = false;
        await offline.setOffline(true);
        await route.abort("internetdisconnected");
        return;
      }
      await route.continue();
    });
    await play.click();
    await hand.waitForTimeout(1_000);
    await expect(screen(hand, "submitted")).toHaveCount(0);
    await offline.setOffline(false);
    await expect(screen(hand, "submitted")).toBeVisible({ timeout: 30_000 });
    await expect(hand.getByText(/You played:/)).toBeVisible();

    // The view holds exactly one submission: the other non-judge still sees exactly one seat caption that says Played (match the caption element: a plate's text runs name, score and caption together, so `\bPlayed` never matches "Score 0Played").
    const other = [ana, sam].find((p) => p !== hand)!;
    await expect(other.locator("ol[aria-label='Seats at the table'] [data-seat] [data-caption]").filter({ hasText: /^(✓ )?Played$/ })).toHaveCount(1, { timeout: 30_000 });

    // A server read that races a write is silent: hold the view read's response until this page's listener has shown a
    // later view, then release it.
    const last = await pollScreen([page, ana, sam].filter((p) => p !== hand), "hand");
    let readStatus: number | undefined;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held: Request | undefined;
    await hand.route(/\/documents:batchGet/, async (route) => {
      if (held || !route.request().postData()?.includes("/views/")) return route.fallback();
      held = route.request();
      const response = await route.fetch();
      readStatus = response.status();
      await released;
      await route.fulfill({ response });
    });
    await hand.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await expect.poll(() => readStatus, { message: "the server read reaches Firestore while the view listener is active" }).toBe(200);
    await screen(last, "hand").locator('[role="radio"]').first().click();
    await last.getByRole("button", { name: /^Play "/ }).click();
    // The view really changed while the response was held.
    await expect(screen(hand, "judgingWait")).toBeVisible({ timeout: 30_000 });
    // The held request's own response: another batchGet would not anchor the window below to the raced read.
    const delivered = hand.waitForResponse((response) => response.request() === held);
    release();
    await delivered;
    // A commit would follow the response at once; this is the window in which it, and its console error, would show.
    await hand.waitForTimeout(2_000);
    expect.soft(commits, "Firestore commit requests").toEqual([]);

    expect.soft(worker.failures(), "service-worker failures on the offline shell happy path").toEqual([]);
    expect.soft(unexpectedConsoleErrors(consoleErrors), "page console errors outside the offline allowlist on the offline shell happy path").toEqual([]);
  } finally {
    await worker.stop();
  }
});

test("two tabs on one seat submit exactly one card", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the two-tab submission race is viewport-neutral");
  const table = await seedTable(page, device, { seats: 3, target: 2 });
  const game = table.game;
  const ana = table.pageOf("Ana");
  const sam = table.pageOf("Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await writeAll(p);
  // Either joiner may be the judge: the race runs on whichever one is on the hand screen.
  const hand = await pollScreen([ana, sam], "hand");
  const other = [ana, sam].find((p) => p !== hand)!;

  const tab = await hand.context().newPage();
  await tab.goto(game.invite);
  await expect(screen(tab, "hand")).toBeVisible({ timeout: 30_000 });
  // Hold the second tab's request until the first has been accepted, so the race is deterministic: the held tab is the
  // loser and its ALREADY_SUBMITTED information must survive the screen change.
  let release!: () => void;
  let holding = false;
  await tab.route("**/command", async (route) => {
    if (!holding) {
      holding = true;
      await new Promise<void>((resolve) => (release = resolve));
    }
    await route.continue();
  });
  const choose = async (p: Page) => {
    await screen(p, "hand").locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
  };
  await choose(tab);
  await expect.poll(() => holding).toBe(true);
  await choose(hand);
  // The hand's own response proves it won before the held tab's request is allowed out; that request is now the loser.
  await expect(screen(hand, "submitted")).toBeVisible({ timeout: 30_000 });
  release();

  // One command wins; both tabs converge on the same single submission.
  for (const p of [hand, tab]) {
    await expect(screen(p, "submitted")).toBeVisible({ timeout: 30_000 });
    await expect(screen(p, "submitted")).toContainText("You played:");
  }
  const own = await Promise.all([hand, tab].map((p) => screen(p, "submitted").textContent()));
  expect(own[0]).toBe(own[1]);

  const notice = tab.locator("[data-command-notice]");
  await expect(notice).toContainText("You've already played a card this round.");
  await expect(notice.getByRole("button", { name: "Dismiss" })).toBeVisible();
  // The other non-judge's view still has one submission in the open round.
  await expect(other.locator("ol[aria-label='Seats at the table'] [data-seat] [data-caption]").filter({ hasText: /^(✓ )?Played$/ })).toHaveCount(1, { timeout: 30_000 });
});
