import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, dismissResult, joinByCode, registryEntry, signInAsHost, type Created } from "./support/game";

test.slow();

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);

/** Fill the writing screen at the first round's target: ten red cards (the pack supplies green). */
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

async function isVisible(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).isVisible().catch(() => false);
}

/** Whether the page is on the over screen once the lazy Loading flash (the screen rides the Sheets chunk) has settled. */
async function atOver(page: Page): Promise<boolean> {
  await page.locator('[data-screen="loading"]').waitFor({ state: "hidden", timeout: 10_000 }).catch(() => undefined);
  return isVisible(page, '[data-screen="over"]');
}

/** True only when `selector` never appears in `page` for the whole duration, checked by an observer plus a 50 ms poll. */
async function absentFor(page: Page, selector: string, durationMs: number): Promise<boolean> {
  return page.evaluate(({ selector, durationMs }) => new Promise<boolean>((resolve) => {
    const seen = () => document.querySelector(selector) !== null;
    if (seen()) return resolve(false);
    let stopped = false;
    let observer: MutationObserver | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stop = (result: boolean) => {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      if (interval !== undefined) clearInterval(interval);
      if (timeout !== undefined) clearTimeout(timeout);
      resolve(result);
    };
    observer = new MutationObserver(() => {
      if (seen()) stop(false);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    interval = setInterval(() => {
      if (seen()) stop(false);
    }, 50);
    timeout = setTimeout(() => stop(!seen()), durationMs);
  }), { selector, durationMs });
}

/** The judge's reveal can follow the last submission by a moment; poll the three phones for it. */
async function judgeReveal(pages: Page[]): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await isVisible(p, '[data-screen="judgeReveal"]')) return (found = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  return found!;
}

async function dismissResults(pages: Page[]): Promise<void> {
  for (const p of pages) await dismissResult(p);
}

const ROUND_SCREENS = ["hand", "submitted", "judgeWait", "judgeReveal", "judgingWait", "sitOut"] as const;

/** A slow view is normal: poll a page into a round screen before deciding whether it must submit. */
async function waitForRoundScreen(page: Page): Promise<string> {
  let found: string | undefined;
  await expect
    .poll(async () => {
      for (const name of ROUND_SCREENS) if (await isVisible(page, `[data-screen="${name}"]`)) return (found = name), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  return found!;
}

/** S9 (#142, #159, #171; #207): the live header is the standings band before `main`, its visible HUD the only visible copy (the accessible line stays sr-only): no Scores disclosure, no list, no tab stop. */
async function standingsStrip(page: Page): Promise<void> {
  const block = page.locator("[data-standings]");
  await expect(block).toHaveCount(1);
  await expect(block.locator("[data-standings-hud]")).toBeVisible();
  await expect(block.locator("[data-standings-hud] [data-standings-slot]")).toHaveCount(3);
  await expect(block.locator("[data-standings-strip]")).toHaveCount(1);
  await expect(block.locator("summary, details, [data-scores], [data-standings-played]")).toHaveCount(0);
  const main = page.locator("main").first();
  expect(await main.evaluate((el, s) => Boolean(s!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING), await block.elementHandle()), "the strip precedes main").toBe(true);
  expect(await block.locator("a[href], button, input, [tabindex]").count(), "no tab stop in the strip").toBe(0);
}

async function playRound(pages: Page[], round: number): Promise<string> {
  let plays = 0;
  for (const p of pages) {
    const state = await waitForRoundScreen(p);
    const shown = await screen(p, state).getAttribute("data-round");
    if (shown !== String(round)) throw new Error(`round ${round}: ${state} shows data-round=${shown ?? "missing"}`);
    if (state === "hand" && round === 1) await standingsStrip(p);
    if (state !== "hand") continue;
    await screen(p, "hand").locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    plays += 1;
    // The last submission auto-closes the round, so the next screen may already be judgingWait, not submitted.
    await expect(screen(p, "hand")).toBeHidden();
  }
  // The judge does not submit: exactly the other seated players play each round.
  expect(plays, `round ${round}: only ${plays} of ${pages.length - 1} non-judges played`).toBe(pages.length - 1);
  const judge = await judgeReveal(pages);
  const name = await screen(judge, "judgeReveal").locator("[data-judge]").getAttribute("data-judge");
  if (name === null) throw new Error(`round ${round}: the judge line is missing or unnamed`);
  await screen(judge, "judgeReveal").locator('[role="radio"]').first().click();
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  // #192: the final round goes straight to the single-layer over result scene (no toast or inline panel), so accept
  // either the round-result toast or the over screen before dismissing any toast.
  await expect
    .poll(async () => {
      for (const p of pages) if ((await isVisible(p, "[data-result]")) || (await isVisible(p, '[data-screen="over"]'))) return true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  await dismissResults(pages);
  return name;
}

// E3 (LLD 7 section 11.2): three players, writing, start, at least two judged rounds and the Over screen.
test("three players play a full game from the lobby to FINISHED", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the full-game journey is viewport-neutral; table and result-scene geometry is owned by table-scene and scenes, and result-toast geometry by a11y");
  await signInAsHost(page);
  let created!: Created;
  await test.step("create and join", async () => {
    created = await createGame(page, "Maya", { target: 2 });
    const ana = await device();
    const sam = await device();
    await joinByCode(ana, created.code, "Ana");
    await joinByCode(sam, created.code, "Sam");
    const pages = [page, ana, sam];
    await test.step("start and write", async () => {
      await page.getByRole("button", { name: "Start game" }).click();
      for (const p of pages) await writeAll(p);
      for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible();
    });

    const judges: string[] = [];
    for (let round = 1; round <= 6; round++) {
      if (await atOver(page)) break;
      judges.push(await playRound(pages, round));
      if (await atOver(page)) break;
    }

    for (const p of pages) {
      await expect(screen(p, "over")).toBeVisible();
      await expect(p.locator("[data-scene-bar] [data-scene-subtitle]")).toHaveText("Finished");
      // #192: header is strip-only; the ranked final standings and winning card are in the in-scene result presentation.
      await expect(p.locator("[data-standings] [data-scores]")).toHaveCount(0);
      await expect(p.locator("[data-standings] summary")).toHaveCount(0);
      const result = p.locator('[data-result-scene][data-phase="finished"]');
      await expect(result).toBeVisible();
      await expect(result.getByRole("list", { name: "Final standings" })).toBeVisible();
      await expect(result.locator("[data-result-card]")).toBeVisible();
      await expect(p.locator("[data-felt], [data-seat-list]")).toHaveCount(0);
    }
    expect(judges.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < judges.length; i++) expect(judges[i]).not.toBe(judges[i - 1]); // the judge rotates every round
    expect(new Set(judges).size).toBeGreaterThan(1);
  });
});

// #191 (LLD 7 sections 7.1 and 11.2): a loaded result toast dismisses itself after 3 s through the Dismiss path, so a
// reload does not replay it. No hover, focus, click or dismiss helper touches the toast before it expires naturally.
test("the result toast auto-dismisses after 3 s and does not replay after reload", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the 3 s toast lifetime is viewport-neutral; result-toast geometry at both widths is owned by a11y");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  const pages = [page, ana, sam];
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeAll(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  let plays = 0;
  for (const p of pages) {
    if (!(await isVisible(p, '[data-screen="hand"]'))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden();
    plays += 1;
  }
  expect(plays).toBe(2);
  const judge = await judgeReveal(pages);
  await judge.locator('[data-screen="judgeReveal"] [role="radio"]').first().click();
  const writer = pages.find((p) => p !== judge)!;
  // Keep the writer foregrounded so Chromium does not throttle its 3 s timer as a background page, and park the pointer
  // and focus away from the bottom of the viewport so the stationary Play click neither hovers the toast (pausing it)
  // nor leaves focus inside it.
  await writer.mouse.move(0, 0);
  await writer.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await writer.bringToFront();
  // Timestamp the toast's appearance in the page from an observer installed before the pick so the 3 s bound is pinned.
  await writer.evaluate(() => {
    const w = window as unknown as { __resultShownAt?: number | undefined };
    w.__resultShownAt = undefined;
    const observer = new MutationObserver(() => {
      if (w.__resultShownAt !== undefined || document.querySelector("[data-result]") === null) return;
      w.__resultShownAt = performance.now();
      observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  const panel = writer.locator("[data-result]");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  const shownAt = await writer.evaluate(() => {
    const w = window as unknown as { __resultShownAt?: number };
    if (w.__resultShownAt === undefined) w.__resultShownAt = performance.now();
    return w.__resultShownAt;
  });
  const nearExpiry = await writer.evaluate(async (shownAt) => {
    const delay = Math.max(0, 2500 - (performance.now() - shownAt));
    await new Promise((resolve) => setTimeout(resolve, delay));
    return { elapsed: performance.now() - shownAt, visible: document.querySelector("[data-result]") !== null };
  }, shownAt);
  expect(nearExpiry.elapsed, "waited to near 2.5 s after the toast appeared").toBeGreaterThanOrEqual(2400);
  expect(nearExpiry.visible, "the result toast is still visible near 2.5 s").toBe(true);
  const goneAfter = await writer.evaluate(async (shownAt) => {
    const deadline = shownAt + 4000;
    while (performance.now() < deadline) {
      if (document.querySelector("[data-result]") === null) return performance.now() - shownAt;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }, shownAt);
  expect(goneAfter, "the result toast is gone within the bounded ~3 s window").not.toBeNull();
  expect(goneAfter!).toBeGreaterThan(2500);
  expect(goneAfter!).toBeLessThanOrEqual(4000);
  await expect
    .poll(async () => ((await registryEntry(writer, game.gameId)) as { lastSeenResolved?: number } | null)?.lastSeenResolved ?? 0, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1);
  await writer.reload();
  await expect
    .poll(async () => {
      for (const name of ["hand", "judgeWait", "judgeReveal", "judgingWait", "submitted"]) if (await isVisible(writer, `[data-screen="${name}"]`)) return true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  expect(await absentFor(writer, "[data-result]", 4000), "the result toast never appears during 4 s after reload").toBe(true);
});
