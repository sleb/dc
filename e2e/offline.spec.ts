import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost } from "./support/game";

// E9/E11 (LLD 7 sections 6.4 and 11.2): the precached shell loads offline with a cached view, commands stay disabled
// until a server answer, a reconnect enables them, and two tabs on one seat submit one card.
test.slow();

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
  await page.getByRole("tab", { name: /^Green cards/ }).click();
  for (let i = 1; i <= 2; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Green card ${i}`, exact: true }).fill(`Green card ${i}`);
  }
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

test("the precached shell paints the cached view offline, and reconnect enables commands", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await writeAll(p);
  // Either joiner may be the round's judge: the offline proof uses whichever one is on the hand screen.
  const hand = await pollScreen([ana, sam], "hand");
  await hand.evaluate(() => navigator.serviceWorker.ready);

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
  await play.click();
  await expect(screen(hand, "submitted")).toBeVisible({ timeout: 30_000 });
});

test("two tabs on one seat submit exactly one card", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await writeAll(p);
  // Either joiner may be the judge: the race runs on whichever one is on the hand screen.
  const hand = await pollScreen([ana, sam], "hand");

  const tab = await hand.context().newPage();
  await tab.goto(game.invite);
  await expect(screen(tab, "hand")).toBeVisible({ timeout: 30_000 });

  const submit = async (p: Page) => {
    await screen(p, "hand").locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
  };
  await Promise.all([submit(hand), submit(tab)]);

  // One command wins; both tabs converge on the same single submission.
  for (const p of [hand, tab]) {
    await expect(screen(p, "submitted")).toBeVisible({ timeout: 30_000 });
    await expect(screen(p, "submitted")).toContainText("You played:");
  }
  const own = await Promise.all([hand, tab].map((p) => screen(p, "submitted").textContent()));
  expect(own[0]).toBe(own[1]);
});
