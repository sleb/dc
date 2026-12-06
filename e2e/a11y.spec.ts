import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import {
  createGame, expectPlayers, joinByCode, joinByLink, openHostConsole, personalLink, signInAsHost,
} from "./support/game";

// X1 (LLD 7 sections 9.2 and 11.3): axe on every reachable screen in the section 7.2 inventory, in both schemes, at the
// project's viewport. The two unreachable screens ("Update required" and "Update needed") are named in the plan.
test.slow();

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);
const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);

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

test("every reachable screen passes axe in both schemes", async ({ page, device }) => {
  await page.goto("/");
  await scan(page, "home");
  await page.goto("/nope");
  await scan(page, "not-found");
  await page.goto("/host/finish");
  await scan(page, "host-finish");

  await signInAsHost(page);
  await scan(page, "host-home");
  const game = await createGame(page, "Maya", { target: 2 });
  await scan(page, "lobby (host)");

  const [ana, sam, lee] = [await device(), await device(), await device()];
  await ana.goto(game.invite);
  await scan(ana, "invite");
  await joinByLink(ana, game.invite, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await joinByCode(lee, game.code, "Lee");
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);
  await scan(ana, "lobby (seat)");

  await ana.getByRole("link", { name: "My seat" }).click();
  await scan(ana, "me");
  await ana.getByRole("button", { name: "Dark" }).click();
  await scan(ana, "me (dark chosen)");
  await ana.getByRole("link", { name: "Back to the game" }).click();
  await expect(screen(ana, "lobby")).toBeVisible();

  // The host leaves the seat, then starts with the three joiners: the host lands on the read-only Board.
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await expect(screen(page, "lobby")).toBeVisible();
  await page.getByRole("button", { name: "Start game" }).click();
  await scan(page, "board");

  const players = [ana, sam, lee];
  for (const p of players) await writeAll(p);
  const hand = await pollScreen(players, "hand");
  await scan(hand, "hand");
  const judge = await pollScreen(players, "judgeWait");
  for (const p of players) {
    if (p === judge) continue;
    await screen(p, "hand").locator('[role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
  }
  const submitter = players.find((p) => p !== judge)!;
  await expect(screen(submitter, "submitted")).toBeVisible();
  await scan(submitter, "submitted");
  await scan(judge, "judgeWait");

  // The judge reveals, and the non-judge sees the read-only judging wait.
  await openHostConsole(page);
  await page.getByRole("button", { name: "Reveal what's in" }).click();
  const reveal = await pollScreen(players, "judgeReveal");
  await scan(reveal, "judgeReveal");
  await openHostConsole(page);
  await scan(page, "host-console");
  await page.getByRole("link", { name: "History" }).click();
  await scan(page, "history");

  await reveal.locator('[role="radio"]').first().click();
  await reveal.getByRole("button", { name: /^Pick "/ }).click();
  await expect.poll(async () => (await Promise.all(players.map((p) => visible(p, "[data-result]")))).some(Boolean), { timeout: 30_000 }).toBe(true);

  // One player leaves mid-game: the other two are paused until a third joins.
  const leaver = players[0]!;
  const rest = players.slice(1);
  await leaver.getByRole("link", { name: "My seat" }).click();
  await leaver.getByRole("button", { name: "Leave game" }).click();
  await leaver.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await scan(leaver, "departed");
  const paused = await pollScreen(rest, "paused");
  await scan(paused, "paused");

  // Reissue one seat: the old device lands on NeedsLink with its captured name.
  await openHostConsole(page);
  await page.getByRole("button", { name: "Reissue link for Ana" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reissue link" }).click();
  const revoked = await pollScreen([ana], "needs-link");
  await scan(revoked, "needs-link");

  // End and delete: Over, then Gone on the remaining seat.
  await openHostConsole(page);
  await page.getByRole("button", { name: "End game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "End game" }).click();
  const over = await pollScreen([sam], "over");
  await scan(over, "over");

  await openHostConsole(page);
  await page.getByRole("button", { name: "Delete game..." }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this game?" });
  await dialog.getByLabel("Type the room code to confirm.").fill(game.code);
  await dialog.getByRole("button", { name: "Delete game" }).click();
  const gone = await pollScreen([sam], "gone");
  await scan(gone, "gone");
});
