import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost, type Created } from "./support/game";

test.slow();

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);

/** Fill the writing screen at the first round's targets: ten red cards and two green. */
async function writeAll(page: Page): Promise<void> {
  await expect(screen(page, "write")).toBeVisible();
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(`Red card ${i}`);
  }
  await page.getByRole("tab", { name: /^Green cards/ }).click();
  for (let i = 1; i <= 2; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Green card ${i}`, exact: true }).fill(`Green card ${i}`);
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
  for (const p of pages) {
    const dismiss = p.getByRole("button", { name: "Dismiss" });
    if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
  }
}

async function playRound(pages: Page[], round: number): Promise<string> {
  for (const p of pages) {
    if (!(await isVisible(p, '[data-screen="hand"]'))) continue;
    await screen(p, "hand").locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    // The last submission auto-closes the round, so the next screen may already be judgingWait, not submitted.
    await expect(screen(p, "hand")).toBeHidden();
  }
  const judge = await judgeReveal(pages);
  const name = await screen(judge, "judgeReveal").locator("[data-judge]").getAttribute("data-judge");
  if (name === null) throw new Error(`round ${round}: the judge line is missing or unnamed`);
  await screen(judge, "judgeReveal").locator('[role="radio"]').first().click();
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.getByRole("button", { name: "Dismiss" }).isVisible().catch(() => false)) return true;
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
    }
    expect(judges.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < judges.length; i++) expect(judges[i]).not.toBe(judges[i - 1]); // the judge rotates every round
    expect(new Set(judges).size).toBeGreaterThan(1);
  });
});
