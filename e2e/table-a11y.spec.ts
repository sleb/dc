import type { Locator, Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { createGame, expectPlayers, holdResult, joinByCode, signInAsHost, writeCards } from "./support/game";

// X1 and X2 (#166; LLD 7 sections 7.1a, 9.1, 9.2 and 11.3, AC1 and AC5): axe on every table scene at N=4 in both schemes, and
// the table's own target-size, focus-ring and live-region checks. Written, typechecked and linted here; the emulator harness
// means they run at the batch PR's slice gate. `scan()` is the one axe helper, so this spec and `e2e/a11y.spec.ts` cannot
// disagree about the tag set. An inline link inside a sentence is exempt from the 44 px rule by WCAG 2.5.5's own exception.
test.slow();

const SEATS = "ol[aria-label='Seats at the table'] > li";
const scene = (page: Page): Locator => page.locator("[data-table-scene]");

type Target = { tag: string; name: string; width: number; height: number; inline: boolean };
/** Every visible target in the table scene and its screen: buttons, links, radios and summaries. */
const targets = (page: Page): Promise<Target[]> =>
  page.locator("[data-table-scene] button, [data-table-scene] a, [data-table-scene] [role='radio'], [data-table-scene] summary").evaluateAll((els) =>
    els.flatMap((el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") return [];
      return [{
        tag: el.tagName.toLowerCase(),
        name: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40),
        width: Math.round(box.width),
        height: Math.round(box.height),
        inline: el.tagName === "A" && style.display === "inline",
      }];
    }),
  );

async function checkScene(page: Page, label: string): Promise<void> {
  // X2: the table layer adds no live region. The one region the scene may hold is the writing screen's 5.4 save chip
  // (`[data-save]`); `ConnectionChip` is only rendered when not live, so no other status belongs here.
  const regions = await scene(page).locator("[aria-live], [role='status'], [role='alert'], [role='log']").evaluateAll((els) => els.map((el) => el.hasAttribute("data-save")));
  expect(regions.every(Boolean), `${label}: a live region inside the scene that is not the writing save chip`).toBe(true);
  expect(regions.length, `${label}: more than the writing save chip`).toBeLessThanOrEqual(1);
  const found = await targets(page);
  expect(found.length, `${label}: the scene has targets to measure`).toBeGreaterThan(0);
  const short = found.filter((t) => !t.inline && (t.width < 44 || t.height < 44));
  expect(short, `${label}: targets under 44x44`).toEqual([]);
}

/** The keyboard focus ring is the stylesheet's 3 px outline, not a colour-only signal. `:focus-visible` is asserted too:
 *  a selected card already carries a 3 px outline, so the width alone would pass with no focus on it. The Tab-then-focus
 *  step leans on Chromium's modality heuristic, which is what a keyboard user produces anyway. */
async function checkFocusRing(page: Page, label: string, target: Locator): Promise<void> {
  await page.keyboard.press("Tab");
  await target.focus();
  const ring = await target.evaluate((el) => {
    const style = getComputedStyle(el);
    return { width: style.outlineWidth, style: style.outlineStyle, focused: el.matches(":focus-visible") };
  });
  expect([label, ring.focused, ring.width, ring.style]).toEqual([label, true, "3px", "solid"]);
}

/** One non-judge plays; the round screen keeps every control reachable. */
async function playOne(page: Page): Promise<void> {
  await page.locator('[data-screen="hand"] [role="radio"]').first().click();
  await page.getByRole("button", { name: /^Play "/ }).click();
}

async function writeAll(page: Page): Promise<void> {
  await expect(page.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(`Red card ${i}`);
  }
  await page.keyboard.press("Tab");
  await expect(page.getByText(/^Still to go: 0 red$/)).toBeVisible({ timeout: 30_000 });
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

/** Leave through Me: the one route a person uses. */
async function leaveGame(page: Page): Promise<void> {
  await page.getByRole("link", { name: "My seat" }).click();
  await expect(page.locator('[data-screen="me"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog", { name: "Leave this game?" }).getByRole("button", { name: "Leave", exact: true }).click();
}

const visible = (page: Page, selector: string): Promise<boolean> => page.locator(selector).isVisible().catch(() => false);

/** #194 (6.9 ruling 1): a pause dims only the felt surface; the seat list and captions keep opacity 1, and the green card
 *  and the pool (with any card in it) keep opacity 1 whenever rendered. The N=10 WRITING pause has `round: null`, so no
 *  green card is drawn there; it is asserted only when present. Covers both densities through MO24 (full) and X1/X2. */
async function expectPauseDimsOnlyFelt(page: Page): Promise<void> {
  const read = await page.evaluate(() => {
    const opacityOf = (selector: string): string | null => {
      const el = document.querySelector<HTMLElement>(selector);
      return el === null ? null : getComputedStyle(el).opacity;
    };
    const poolChildren = [...document.querySelectorAll<HTMLElement>("[data-area='pool'] *")].map((el) => getComputedStyle(el).opacity);
    return {
      feltSurface: opacityOf("[data-felt-surface]"),
      greenCard: opacityOf("[data-felt-green]"),
      greenText: opacityOf("[data-felt-green] span"),
      pool: opacityOf("[data-area='pool']"),
      poolChildrenOne: poolChildren.every((o) => o === "1"),
      seatList: opacityOf("[data-seat-list]"),
      caption: opacityOf("[data-seat-list] [data-caption]"),
    };
  });
  expect({
    feltSurface: read.feltSurface,
    pool: read.pool,
    poolChildrenOne: read.poolChildrenOne,
    seatList: read.seatList,
    caption: read.caption,
  }).toEqual({
    feltSurface: "0.5",
    pool: "1",
    poolChildrenOne: true,
    seatList: "1",
    caption: "1",
  });
  expect(read.greenCard === null, "green card and its text span render together").toBe(read.greenText === null);
  if (read.greenCard !== null) expect(read.greenCard, "green card keeps full opacity").toBe("1");
  if (read.greenText !== null) expect(read.greenText, "green text keeps full opacity").toBe("1");
}
const pollScreen = async (pages: Page[], name: string): Promise<Page> => {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (await visible(p, `[data-screen="${name}"]`)) return (found = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  return found!;
};

// X1 and X2: the nine scenes of LLD 7 section 7.1a at N=4 in both schemes on the phone project; a11y owns the both-project
// screen walk. The game is normal (no reduced motion), so the scene is the end state between plans: `scan()` itself
// emulates reduced motion and sets each scheme.
test("X1/X2 axe, targets, focus rings and no scene live region at N=4", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the densest table layout runs on the phone project; a11y owns the both-project axe walk");
  const [ana, sam, lee] = [await device(), await device(), await device()];
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await joinByCode(lee, game.code, "Lee");
  const pages = [page, ana, sam, lee];
  for (const p of pages) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);

  // Lobby.
  await scan(page, "table lobby");
  await checkScene(page, "table lobby");
  await checkFocusRing(page, "lobby start", page.getByRole("button", { name: "Start game" }));

  // The host leaves its seat before the start: an unseated host is the spectator scene of section 7.1a (a public spectator
  // needs `settings.spectators`, which defaults off). Three seats still start the game.
  await leaveGame(page);
  await page.getByRole("button", { name: "Start game" }).click();
  const seats = [ana, sam, lee];
  for (const p of seats) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });

  // Spectator: the unseated host's Board, masked with the banner.
  await expect(page.locator('[data-screen="board"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-banner='spectating']")).toBeVisible({ timeout: 30_000 });
  await scan(page, "table spectator");
  await checkScene(page, "table spectator");

  // Writing.
  await scan(ana, "table writing");
  await checkScene(ana, "table writing");
  for (const p of seats) await writeAll(p);

  // Submitting: one non-judge plays and sits on Submitted while the round is open.
  const judge = await pollScreen(seats, "judgeWait");
  const players = seats.filter((p) => p !== judge); // both non-judges must play for allIn to close the round
  const [first, second] = players;
  await playOne(first!);
  await expect(first!.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  await scan(first!, "table submitting");
  await checkScene(first!, "table submitting");

  // Judging: the second play closes the round; the judge reveals and the other waits on judgingWait.
  await playOne(second!);
  const revealPage = await pollScreen(seats, "judgeReveal");
  const nonJudge = await pollScreen(seats, "judgingWait");
  await scan(revealPage, "table judging (judge)");
  await scan(nonJudge, "table judging (non-judge)");
  await checkScene(revealPage, "table judging");
  await checkFocusRing(revealPage, "reveal first card", revealPage.locator('[data-screen="judgeReveal"] [role="radio"]').first());
  await revealPage.locator('[data-screen="judgeReveal"] [role="radio"]').first().click();
  await checkFocusRing(revealPage, "reveal confirm", revealPage.getByRole("button", { name: /^Pick/ }));

  // Result.
  await revealPage.getByRole("button", { name: /^Pick "/ }).click();
  const resultPage = await pollScreen(seats, "hand");
  // Hold the toast with focus inside while axe, target sizing and the focus ring checks run (#191).
  await holdResult(resultPage);
  await scan(resultPage, "table result");
  await checkScene(resultPage, "table result");
  await checkFocusRing(resultPage, "result dismiss", resultPage.locator("[data-result]").getByRole("button", { name: "Dismiss" }));

  // Pause and departure: the two non-judges leave, which drops the active count below three. The unseated host keeps the
  // Host console link on `page` for the End game step.
  const [leaverA, leaverB] = players;
  await leaveGame(leaverA!);
  await expect(leaverA!.locator('[data-screen="departed"]')).toBeVisible({ timeout: 30_000 });
  await scan(leaverA!, "departed page (no table)");
  // The departure layer on a table (a greyed seat), not the leaver's Departed page: the judge still has the table.
  await scan(judge, "table departure (greyed seat)");
  await checkScene(judge, "table departure");
  await leaveGame(leaverB!);
  const paused = await pollScreen(seats, "paused");
  await expect(paused.locator("[data-layer='pause']")).toHaveAttribute("data-active", "true", { timeout: 30_000 });
  await expectPauseDimsOnlyFelt(paused);
  await scan(paused, "table pause");
  await checkScene(paused, "table pause");

  // Over (#192: the host ends the game here, so ENDED renders the ended result scene; no felt or seat list, ranked list present).
  await page.getByRole("link", { name: "Host console" }).first().click();
  await page.getByRole("button", { name: "End game" }).click();
  await page.getByRole("dialog", { name: "End this game?" }).getByRole("button", { name: "End game" }).click();
  const over = await pollScreen(seats, "over");
  await expect(over.locator('[data-result-scene][data-phase="ended"]')).toBeVisible();
  await expect(over.locator("[data-felt], [data-seat-list]")).toHaveCount(0);
  await expect(over.getByRole("list", { name: "Final standings" })).toBeVisible();
  await expect(over.locator("[data-result-scene] [data-result-card], [data-result-scene] [data-winner-owner], [data-result-scene] [data-card]")).toHaveCount(0);
  await scan(over, "table over");
  await checkScene(over, "table over");
});

/** M7 (#219): at ten plates the host's chip is on screen, straddles the plate's bottom edge and touches no other plate. */
async function expectHostChipClear(page: Page): Promise<void> {
  const chip = page.locator(`${SEATS} [data-marks] [data-glyph='host']`);
  await expect(chip, "exactly one visible host chip").toHaveCount(1);
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("aria-hidden", "true");
  const found = await page.locator(SEATS).evaluateAll((lis) => {
    const rect = (el: Element) => el.getBoundingClientRect().toJSON() as { left: number; right: number; top: number; bottom: number };
    const host = lis.find((li) => li.querySelector("[data-glyph='host']") !== null)!;
    const chipBox = rect(host.querySelector("[data-glyph='host']")!);
    const own = rect(host);
    return {
      straddles: chipBox.top < own.bottom && chipBox.bottom > own.bottom,
      hits: lis.filter((li) => li !== host).filter((li) => {
        const o = rect(li);
        return chipBox.left <= o.right && o.left <= chipBox.right && chipBox.top <= o.bottom && o.top <= chipBox.bottom;
      }).length,
    };
  });
  expect(found, "the host chip straddles its plate's bottom edge and clears every other plate").toEqual({ straddles: true, hits: 0 });
}

// X1 at N=10 is a sample, not the full walk: the ten-seat lobby and the paused ten-seat table after eight seats leave.
// Writing, submitting, judging, result, departure and over at ten plates are not walked here (ten players writing is the cost
// the plan's risk note names); the nine-scene walk above is N=4, and 6.12 judges the ten-plate feel by eye. The narrowing is
// recorded in LLD 7 sections 7.1a and 11.3.
test("X1/X2 the sampled ten-seat lobby and pause pass axe and the target checks", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the ten-seat densest table sample runs on the phone project; a11y owns the both-project axe walk");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const others: Page[] = [];
  for (let i = 1; i <= 9; i++) {
    const p = await device();
    p.setDefaultTimeout(30_000);
    await joinByCode(p, game.code, `P${i}`);
    others.push(p);
  }
  for (const p of [page, ...others]) await expect(p.locator(`${SEATS}`)).toHaveCount(10, { timeout: 30_000 });
  await scan(page, "table lobby N=10");
  await checkScene(page, "table lobby N=10");
  await expectHostChipClear(page);

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ...others]) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  // Eight leave without writing: two active seats, so the table pauses with all ten plates still drawn.
  for (const p of others.slice(1)) await leaveGame(p);
  await expect(page.locator('[data-layer="pause"]'), "the ten-seat table pauses").toHaveAttribute("data-active", "true", { timeout: 30_000 });
  expect(await page.locator(SEATS).count()).toBe(10);
  await expectPauseDimsOnlyFelt(page);
  await scan(page, "table pause N=10");
  await checkScene(page, "table pause N=10");
  await scan(others[0]!, "table N=10 (other player)");
});

// The keyboard round is its own spec (`e2e/keyboard.spec.ts`, X3). This spec's focus-ring checks are the pointer-free subset
// X2 asks for; X3 drives a whole round from the keyboard and is the AC2 proof.
