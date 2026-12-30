import type { Locator, Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { hoverResult } from "./support/game";
import { seedTable } from "./support/seed";

// X3 (#166; LLD 7 section 7.1a, AC2): a whole round from the keyboard at 390x844 and 1280x720, reduced motion on. Every table
// control is reached with Tab and activated with Enter or Space; the draft is typed, not filled. Stated relaxation (the plan's
// risk note): the first draft field is focused programmatically, because Chromium's Tab path into a controlled row is unstable,
// and everything after it is keyboard-only. A failure here is a real AC2 finding; written, typechecked and linted in 6.9, run at
// the slice gate with the emulator harness.
test.slow();

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 720 };

/** Press Tab until the locator is the focused element. Bounded: a control out of the tab order fails rather than hangs. */
async function tabTo(page: Page, target: Locator, max = 120): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab did not reach ${String(target)} within ${max} presses`);
}

const screenVisible = (page: Page, name: string): Promise<boolean> => page.locator(`[data-screen="${name}"]`).isVisible().catch(() => false);
async function pollScreen(pages: Page[], name: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (await screenVisible(p, name)) return (found = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  return found!;
}

/** Write ten red cards without a pointer: the first field is focused (relaxation), the rest is Tab, Enter and typing. */
async function writeFromKeyboard(page: Page): Promise<void> {
  await expect(page.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "Red card 1", exact: true }).focus();
  await page.keyboard.type("First card");
  for (let i = 2; i <= 10; i++) {
    await tabTo(page, page.getByRole("button", { name: "Add a card" }));
    await page.keyboard.press("Enter");
    await tabTo(page, page.getByRole("textbox", { name: `Red card ${i}`, exact: true }), 200);
    await page.keyboard.type(`Card ${i}`);
  }
  await tabTo(page, page.getByRole("button", { name: "Finish writing" }));
  await page.keyboard.press("Enter");
  // Ready, or the round start: the judge waits (`judgeWait`) and the last finisher may land on their hand.
  await expect
    .poll(async () => (await screenVisible(page, "ready")) || (await screenVisible(page, "hand")) || (await screenVisible(page, "judgeWait")), { timeout: 30_000 })
    .toBe(true);
}

/** Pick a card, type a pitch and play, all from the keyboard; returns the focused element before the remote round close. */
async function playFromKeyboard(page: Page): Promise<string> {
  await expect(page.locator('[data-screen="hand"]')).toBeVisible({ timeout: 30_000 });
  const first = page.locator('[data-screen="hand"] [role="radio"]').first();
  await tabTo(page, first);
  // Compare identity, not the checked state: the hand opens with nothing selected, so both radios read "false".
  const focusedCard = (): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest("[data-card-id]")?.getAttribute("data-card-id") ?? null);
  const start = await focusedCard();
  await page.keyboard.press("ArrowDown"); // roving moves focus only
  const moved = await focusedCard();
  expect(moved, "an arrow moves focus to another radio").not.toBe(start);
  expect(moved, "the arrow landed on a radio").not.toBeNull();
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-checked")), "an arrow does not select").toBe("false");
  await page.keyboard.press("Space"); // select
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-checked")), "Space selects the focused card").toBe("true");
  // The roving radios stay one tab stop; the selected card's bookmark is its own native stop before the dock.
  const cellIndex = await page.evaluate(() => {
    const cell = document.activeElement?.closest("[data-hand-cell]");
    return cell ? [...document.querySelectorAll('[data-screen="hand"] [data-hand-cell]')].indexOf(cell) : -1;
  });
  expect(cellIndex, "the selected radio sits in a hand card cell").toBeGreaterThanOrEqual(0);
  const bookmark = page.locator('[data-screen="hand"] [data-hand-cell]').nth(cellIndex).locator("[data-bookmark]");
  await page.keyboard.press("Tab");
  await expect(bookmark).toBeFocused();
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
  await tabTo(page, page.getByLabel("Pitch it (optional)"));
  await expect(page.locator("[data-pitch-dock]").getByLabel("Pitch it (optional)")).toBeFocused();
  await page.keyboard.type("Keyboard pitch");
  await tabTo(page, page.getByRole("button", { name: /^Play "/ }));
  await expect(page.locator("[data-confirm-bar]").getByRole("button", { name: /^Play "/ })).toBeFocused();
  await page.keyboard.press("Enter");
  // Submitted, unless this play was the round's last: then the screen is the judge reveal or the judging wait.
  await expect
    .poll(async () => (await screenVisible(page, "submitted")) || (await screenVisible(page, "judgeReveal")) || (await screenVisible(page, "judgingWait")), { timeout: 30_000 })
    .toBe(true);
  // The own action moves focus to this screen's heading (LLD 7 section 9.2); the caller checks the remote change does not.
  await expect(page.locator("h1")).toBeFocused();
  return page.evaluate(() => document.activeElement?.tagName ?? "");
}

/** The judge: roving through the reveal, Space to select, Enter to pick. */
async function pickFromKeyboard(page: Page): Promise<void> {
  await expect(page.locator('[data-screen="judgeReveal"]')).toBeVisible({ timeout: 30_000 });
  await tabTo(page, page.locator('[data-screen="judgeReveal"] [role="radio"]').first());
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await tabTo(page, page.getByRole("button", { name: /^Pick "/ }));
  await page.keyboard.press("Enter");
}

async function runRound(page: Page, device: () => Promise<Page>, viewport: { width: number; height: number }): Promise<void> {
  const table = await seedTable(page, device, {
    seats: 3,
    target: 2,
    prepare: async (p) => {
      await p.setViewportSize(viewport);
      await p.emulateMedia({ reducedMotion: "reduce" });
    },
  });
  const pages = table.pages;
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeFromKeyboard(p);

  const judge = await pollScreen(pages, "judgeWait");
  const players = pages.filter((p) => p !== judge);
  const [writer, other] = players as [Page, Page];
  const focusBefore = await playFromKeyboard(writer);

  // The other seat's play closes the round (allIn): a remote screen change moves no focus and announces through the route's region.
  await playFromKeyboard(other);
  const reveal = await pollScreen(pages, "judgeReveal");
  await pollScreen(pages, "judgingWait");
  // The remote round close replaces the writer's screen, so the submitted heading is removed; the app must not move focus to
  // the new screen's heading. The browser drops focus to body, which is "no focus move", not a programmatic move.
  expect(focusBefore).toBe("H1");
  await expect.poll(() => writer.evaluate(() => document.activeElement?.tagName ?? "")).toBe("BODY");
  await pickFromKeyboard(reveal);

  // The result toast: pointer hover pauses the 3 s countdown without moving focus (#191); Dismiss is still a real button
  // reached and pressed from the keyboard, with no programmatic focus move.
  await hoverResult(writer);
  expect(await writer.evaluate(() => document.activeElement?.tagName ?? ""), "a remote result moved focus").toBe("BODY");
  await tabTo(writer, writer.locator("[data-result]").getByRole("button", { name: "Dismiss" }));
  await writer.keyboard.press("Enter");
  await expect(writer.locator("[data-result]")).toHaveCount(0);

  // Reduced motion: no flight, no motion node, and nothing left running on any page.
  for (const p of pages) {
    await expect(p.locator("[data-flight], [data-motion]")).toHaveCount(0);
    await expect.poll(() => p.evaluate(() => document.getAnimations().length), { timeout: 10_000 }).toBe(0);
  }
}

test("X3 a whole round from the keyboard at 390x844 with reduced motion", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the 390x844 round runs on the phone project");
  await runRound(page, device, PHONE);
});

test("X3 a whole round from the keyboard at 1280x720 with reduced motion", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the 1280x720 round runs on the desktop project");
  await runRound(page, device, DESKTOP);
});
