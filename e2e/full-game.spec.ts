import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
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

/** S9 (#142, #159, #171): the live header is the strip alone, before `main`: no Scores disclosure, no list, no tab stop. */
async function standingsStrip(page: Page): Promise<void> {
  const block = page.locator("[data-standings]");
  await expect(block).toHaveCount(1);
  await expect(block.locator("[data-standings-strip]")).toBeVisible();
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
  await expect
    .poll(async () => {
      for (const p of pages) if (await isVisible(p, "[data-result]")) return true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  await dismissResults(pages);
  return name;
}

// E3 (LLD 7 section 11.2): three phones, writing, start, at least two judged rounds and the Over screen.
test("three players play a full game from the lobby to FINISHED", async ({ page, device }) => {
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
      if (await isVisible(page, '[data-screen="over"]')) break;
      judges.push(await playRound(pages, round));
      if (await isVisible(page, '[data-screen="over"]')) break;
    }

    for (const p of pages) {
      await expect(screen(p, "over")).toBeVisible();
      await expect(p.getByRole("heading", { name: /Finished/ })).toBeVisible();
      await expect(p.locator("[data-standings] [data-scores]")).toBeVisible(); // Over keeps the open final list (#171)
      await expect(p.locator("[data-standings] summary")).toHaveCount(0);
    }
    expect(judges.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < judges.length; i++) expect(judges[i]).not.toBe(judges[i - 1]); // the judge rotates every round
    expect(new Set(judges).size).toBeGreaterThan(1);
  });
});

// #191 (LLD 7 sections 7.1 and 11.2): a loaded result toast dismisses itself after 3 s through the Dismiss path, so a
// reload does not replay it. No hover, focus, click or dismiss helper touches the toast before it expires naturally.
test("the result toast auto-dismisses after 3 s and does not replay after reload", async ({ page, device }) => {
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
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  const writer = pages.find((p) => p !== judge)!;
  const panel = writer.locator("[data-result]");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toHaveCount(0, { timeout: 10_000 });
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
  await writer.waitForTimeout(1000);
  await expect(writer.locator("[data-result]")).toHaveCount(0);
});
