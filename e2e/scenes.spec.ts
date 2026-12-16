import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createGame, dismissResult, joinByCode, openHostConsole, signInAsHost, writeCards } from "./support/game";

// MO23 to MO25 (#165; LLD 7 section 7.1a, Scenes lobby, pause, departure, spectator and over): the remaining table scenes in a
// real browser at 390x844. Written, typechecked and linted here; they run at the batch PR's slice gate, because they need the
// emulator harness. Three phones, because a judged round takes MIN_PLAYERS=3 (gameplay.md).
test.slow();

const PHONE = { width: 390, height: 844 };
const SEATS = "ol[aria-label='Seats at the table'] > li";

const isVisible = (page: Page, selector: string): Promise<boolean> => page.locator(selector).isVisible().catch(() => false);
const opacity = (page: Page, selector: string): Promise<string> => page.locator(selector).first().evaluate((el) => getComputedStyle(el).opacity);
/** Seat boxes relative to the felt, so a notice or reason line above the table cannot move them: what "keeps its slot" means. */
const seatBoxes = (page: Page): Promise<Array<{ slot: string | null; x: number; y: number; width: number; height: number }>> =>
  page.evaluate((selector) => {
    const origin = document.querySelector("[data-felt]")!.getBoundingClientRect();
    return [...document.querySelectorAll(selector)].map((el) => {
      const box = el.getBoundingClientRect();
      return { slot: el.getAttribute("data-slot"), x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height };
    });
  }, SEATS);
/** Sub-pixel boxes rounded: a box only has to stay where it was, not byte-identical across two screens. */
const rounded = (boxes: Awaited<ReturnType<typeof seatBoxes>>) => boxes.map((b) => ({ slot: b.slot, x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }));
const settled = (page: Page) => expect.poll(() => page.evaluate(() => document.getAnimations().length), { timeout: 10_000 }).toBe(0);
// #192: the over base has no seat avatars (the decorative podium portraits are still frames), so a settled over scene
// has zero running animations of any kind (`settled`).

/** One player leaves through Me: the one route to `leave` that a person uses. */
async function leaveGame(page: Page): Promise<void> {
  await page.getByRole("link", { name: "My seat" }).click();
  await expect(page.locator('[data-screen="me"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog", { name: "Leave this game?" }).getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.locator('[data-screen="me"]')).toBeHidden({ timeout: 30_000 });
}

/** Three players started and writing, at 390x844, all on a round screen. */
async function playingRound(pages: Page[]): Promise<{ gameId: string; code: string }> {
  for (const p of pages) await p.setViewportSize(PHONE);
  const [host, ana, sam] = pages as [Page, Page, Page];
  await signInAsHost(host);
  const game = await createGame(host, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await host.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  return { gameId: game.gameId, code: game.code };
}

// MO23: a leaver mid-round. The seat greys in place at the slot it held, keeps its name and its position, the departure layer is
// active, the #126 notice names them, and nothing flies toward a seat.
test("MO23 a leaver's seat greys in place and the notice names them at 390x844", async ({ page, device }) => {
  const [ana, sam] = [await device(), await device()];
  await playingRound([page, ana, sam]);
  const before = await seatBoxes(page);
  expect(before).toHaveLength(3);
  const anaSlot = await page.locator(SEATS).filter({ hasText: "Ana" }).getAttribute("data-slot");

  await leaveGame(ana);
  await settled(page);
  const departed = page.locator(`${SEATS}[data-departed]`);
  await expect(departed).toHaveCount(1, { timeout: 30_000 });
  await expect(departed.locator("[data-seat-name]")).toContainText("Ana");
  await expect(departed).toHaveAttribute("data-slot", anaSlot!);
  await expect(departed.locator("[data-avatar-fade]")).toHaveClass(/grayscale/);
  await expect(page.locator("[data-layer='departure']")).toHaveAttribute("data-active", "true");
  // The seat stayed where it was: same slots (three seats, same boxes), same count.
  const after = await seatBoxes(page);
  expect(after).toHaveLength(3);
  expect(rounded(after)).toEqual(rounded(before));
  // The #126 notice, unchanged: one toast names the leaver; nothing on the motion layer names a seat.
  // The #126 sentence is carried twice by design: the toast and the route's one LiveRegion. Scope to the toast.
  await expect(page.locator("[data-departure-notice]").getByText(/Ana (left|was removed)/)).toHaveCount(1);
  await expect(page.locator("[data-flight] [data-seat-id], [data-motion] [data-seat-id]")).toHaveCount(0);
});

// MO24: pause and resume. The felt, each avatar and each played outline dim to half opacity, the seats keep their slots and
// boxes, every text node keeps full opacity (ruling 1, 6.9), the reason line says what the table waits for, the queue is
// finished, and a resume clears the dim and plays the new view's plan.
test("MO24 a pause dims the felt and avatars and a resume clears it at 390x844", async ({ page, device }) => {
  const [ana, sam] = [await device(), await device()];
  const { code } = await playingRound([page, ana, sam]);
  const before = await seatBoxes(page);

  await leaveGame(sam);
  await expect(page.locator('[data-screen="paused"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-layer='pause']")).toHaveAttribute("data-active", "true");
  await expect.poll(() => opacity(page, "[data-felt-surface]")).toBe("0.5");
  await expect.poll(() => opacity(page, `${SEATS} [data-avatar-fade]`)).toBe("0.5");
  // Text is never dimmed: the list and the caption keep full opacity, and the felt's green card and pool stay at 1 (#194).
  await expect.poll(() => opacity(page, "[data-seat-list]")).toBe("1");
  await expect.poll(() => opacity(page, `${SEATS} [data-caption]`)).toBe("1");
  await expect.poll(() => opacity(page, "[data-felt-green]")).toBe("1");
  await expect.poll(() => opacity(page, "[data-felt-green] span")).toBe("1");
  await expect.poll(() => opacity(page, "[data-area='pool']")).toBe("1");
  await expect(page.getByText("Waiting for 1 more player")).toBeVisible();
  await expect(page.getByText(/picks up again once enough players/)).toBeVisible();
  // Opacity only: every slot and box is where it was, and the queue is finished (nothing animating).
  await settled(page);
  expect(rounded(await seatBoxes(page))).toEqual(rounded(before));

  // A fourth player joins and writes: the game picks up and the table undims. A mid-game joiner lands on the write screen
  // (sit-out/writing for the next round), never the lobby, so `joinByCode`'s lobby wait does not apply here.
  const noa = await device();
  await noa.setViewportSize(PHONE);
  await noa.goto("/");
  await noa.getByLabel("Room code").fill(code);
  await noa.getByLabel("Your name").fill("Noa");
  await noa.getByRole("button", { name: "Join game" }).click();
  // The one-time save sheet opens after the join; wait for Continue rather than reading isVisible straight away, or the open
  // dialog blocks the write screen's own buttons.
  await noa.getByRole("dialog", { name: "Save your personal link" }).getByRole("button", { name: "Continue" }).click({ timeout: 15_000 }).catch(() => {});
  await expect(noa.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  await writeCards(noa);
  await expect(page.locator("[data-layer='pause']")).toHaveAttribute("data-active", "false", { timeout: 30_000 });
  await expect.poll(() => opacity(page, "[data-felt-surface]")).toBe("1");
  await expect.poll(() => opacity(page, `${SEATS} [data-avatar-fade]`)).toBe("1");
  await expect.poll(() => opacity(page, "[data-seat-list]")).toBe("1");
  await expect(page.getByText(/more players?$/)).toHaveCount(0);
});

// MO25: the finish. The single-layer result scene replaces the felt and seats in the table box (winner line, podium,
// ranked final standings, rounds played, winning card), with no fold; a game the host then ends keeps the ended note and
// has no winner line or winning card.
test("MO25 the finish renders the result scene and ENDED has no winner", async ({ page, device }) => {
  const [ana, sam] = [await device(), await device()];
  const pages = [page, ana, sam];
  await playingRound(pages);
  const over = (p: Page): Promise<boolean> => isVisible(p, '[data-screen="over"]');

  for (let round = 1; round <= 6; round++) {
    if (await over(page)) break;
    for (const p of pages) await dismissResult(p);
    // Every seat is on some live round screen: a player who has played is on `submitted`, the judge waits on `judgeWait` or
    // has `judgeReveal`, and a judge-wait non-judge may be `judgingWait`. Only the hand acts.
    const liveScreens = ["hand", "judgeReveal", "judgeWait", "judgingWait", "submitted", "over"];
    for (const p of pages) {
      await expect
        .poll(async () => {
          for (const name of liveScreens) if (await isVisible(p, `[data-screen="${name}"]`)) return true;
          return false;
        }, { timeout: 30_000 })
        .toBe(true);
      if (!(await isVisible(p, '[data-screen="hand"]'))) continue;
      await p.locator('[data-screen="hand"] [role="radio"]').first().click();
      await p.getByRole("button", { name: /^Play "/ }).click();
      await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    }
    let judge: Page | undefined;
    await expect
      .poll(async () => {
        for (const p of pages) if (await isVisible(p, '[data-screen="judgeReveal"]')) return (judge = p), true;
        return false;
      }, { timeout: 30_000 })
      .toBe(true);
    // A result toast that arrived after the round's dismissal can cover the reveal; clear it before acting. The judge's
    // reveal can also re-render as the round closes, so wait for an enabled card and an enabled Pick before clicking.
    await dismissResult(judge!);
    const card = judge!.locator('[data-screen="judgeReveal"] [role="radio"]').first();
    await expect(card).toBeEnabled({ timeout: 30_000 });
    await card.click();
    const pick = judge!.getByRole("button", { name: /^Pick "/ });
    await expect(pick).toBeEnabled({ timeout: 30_000 });
    await pick.click();
    // Let the judge's page leave the reveal before the next round's screens are polled, so a stale card is never clicked.
    await expect(judge!.locator('[data-screen="judgeReveal"]')).toHaveCount(0, { timeout: 30_000 });
  }

  for (const p of pages) {
    await expect(p.locator('[data-screen="over"]')).toBeVisible({ timeout: 30_000 });
    await expect(p.getByRole("heading", { name: /Final results/ })).toBeVisible();
    await dismissResult(p);
    // #192: single-layer over base: the result scene replaces felt and seats; no inline result, no duplicate Winner line.
    const result = p.locator('[data-result-scene][data-phase="finished"]');
    await expect(result).toBeVisible();
    await expect(p.locator("[data-felt], [data-seat-list], ol[aria-label='Seats at the table']")).toHaveCount(0);
    await expect(p.locator("[data-result]")).toHaveCount(0);
    await expect(p.locator("main").getByText(/^Winner: /)).toHaveCount(0);
    await expect(result).toContainText(/Winner: /);
    await expect(result.locator("[data-result-podium]")).toHaveAttribute("aria-hidden", "true");
    await expect(result.getByRole("list", { name: "Final standings" })).toBeVisible();
    await expect(result).toContainText(/\d+ rounds? played/);
    await expect(result.locator("[data-result-card]")).toBeVisible();
    await expect(result.locator("[data-winner-owner]")).toContainText(/^Winning card by /);
    // With the People's Choice variant off (the create form's default) `awards` is null, so Over has no awards podium.
    await settled(p);
    await expect(p.locator("[data-standings] [data-scores]")).toHaveCount(0);
    await expect(p.locator("[data-podium]")).toHaveCount(0);
    await expect(p.locator("[data-flight], [data-motion]")).toHaveCount(0);
  }

  // ENDED: the host ends the finished game; the same players' Over screen says so and the result scene has no winner line or card.
  await openHostConsole(page);
  await page.getByRole("button", { name: "End game" }).click();
  await page.getByRole("dialog", { name: "End this game?" }).getByRole("button", { name: "End game" }).click();
  // The console route renders no game screen (no Over, no result scene): the seated players' pages carry the change.
  for (const p of [ana, sam]) {
    // #192: the ended copy is intentionally duplicated in Over and ResultScene; scope this wait to Over's main.
    await expect(p.locator("main").getByText("The host ended this game")).toBeVisible({ timeout: 30_000 });
    await dismissResult(p);
    const ended = p.locator('[data-result-scene][data-phase="ended"]');
    await expect(ended).toBeVisible();
    await expect(ended).toContainText("The host ended this game");
    await expect(ended).not.toContainText("Winner:");
    await expect(ended.locator("[data-result-card], [data-winner-owner], [data-card]")).toHaveCount(0);
    await expect(p.locator("main").getByText(/^Winner: /)).toHaveCount(0);
    await expect(p.locator("[data-felt], [data-seat-list]")).toHaveCount(0);
    await expect(ended).toContainText(/\d+ rounds? played/);
  }
});
