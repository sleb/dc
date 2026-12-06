import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost } from "./support/game";

// E9/E11 (LLD 7 sections 6.4 and 11.2): the precached shell loads offline with a cached view, commands stay disabled
// until a server answer, a reconnect enables them, and two tabs on one seat submit one card.
test.slow();

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);
const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);
type RefusalWindow = Window & { __sawRefusal?: boolean };

/** Records the refusal even if the view listener unmounts the hand screen before the assertion runs. */
async function watchForRefusal(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as RefusalWindow;
    w.__sawRefusal = false;
    const check = () => {
      if (document.body.innerText.includes("You've already played a card this round.")) w.__sawRefusal = true;
    };
    check();
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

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

  // The view holds exactly one submission: the other non-judge still sees one of two played.
  const other = [ana, sam].find((p) => p !== hand)!;
  await expect(other.getByText(/1 of 2 have played/)).toBeVisible({ timeout: 30_000 });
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
  const other = [ana, sam].find((p) => p !== hand)!;

  const tab = await hand.context().newPage();
  await tab.goto(game.invite);
  await expect(screen(tab, "hand")).toBeVisible({ timeout: 30_000 });
  await watchForRefusal(hand);
  await watchForRefusal(tab);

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

  const sawRefusal = await tab.evaluate(() => (window as RefusalWindow).__sawRefusal === true);
  expect(sawRefusal).toBe(true);
  // The other non-judge's view still has one submission in the open round.
  await expect(other.getByText(/1 of 2 have played/)).toBeVisible({ timeout: 30_000 });
});
