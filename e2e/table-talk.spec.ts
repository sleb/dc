import type { Locator, Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

// V7 (#168/#277; LLD 7 sections 7.1a, 9.1, 9.2 and 11.3): the table talk picker journey on the phone project: keyboard
// open/Escape/focus return/Enter choose, touch and pointer activation, the remote live line/bubble and the
// reduced-motion static bubble, with the AX1 allowlisted scans of the open picker and N=4 bubble kept here. Dialog
// semantics, copy and 44 px classes are owned by `TalkPicker.test.tsx`; compact talk structure/placement by
// `Seat.test`/`TableScene.test`/`markers.test`; open-picker 44 px targets, E1 strip-row geometry/screenshots and the
// compact-bubble clearance loop are owned by `e2e/table-talk-layout.spec.ts`; the native <dialog> focus trap is platform
// behaviour and intentionally unasserted (TT3). Written, typechecked and linted in 6.11; runs at the batch PR's slice gate
// with the emulator harness.
test.slow();

const SEATS = "ol[aria-label='Seats at the table'] > li";

async function tabTo(page: Page, target: Locator, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab did not reach ${String(target)} within ${max} presses`);
}

test("V7 the talk picker is keyboard and touch reachable, axe clean and announces one remote line", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the talk picker keyboard, touch and pointer flow is exercised on the phone project");
  const [ana, sam] = [await device(), await device()];
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);
  await expect(ana.locator("[data-talk-trigger]")).toHaveCount(0); // no talk in the lobby

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });

  // The remote viewer uses reduced motion for the bubble assertion below.
  await sam.emulateMedia({ reducedMotion: "reduce" });

  const trigger = ana.locator("[data-talk-trigger]");
  await expect(trigger).toBeVisible({ timeout: 30_000 });

  // Keyboard opens the existing dialog; focus moves inside it; Escape closes and returns focus to the trigger.
  await trigger.focus();
  await ana.keyboard.press("Enter");
  const dialog = ana.getByRole("dialog", { name: "Say something" });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await scan(ana, "table talk picker");
  await ana.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Reopen from the keyboard and choose "Nice" with Enter.
  await ana.keyboard.press("Enter");
  await expect(ana.getByRole("dialog", { name: "Say something" })).toBeVisible({ timeout: 10_000 });
  const nice = ana.getByRole("dialog", { name: "Say something" }).getByRole("button", { name: "Nice", exact: true });
  await tabTo(ana, nice);
  await ana.keyboard.press("Enter");
  await expect(ana.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toBeDisabled({ timeout: 15_000 });

  // Remote viewer: the bubble shows the emote statically under reduced motion, with one route live-region line.
  const anaSeat = sam.locator(`${SEATS}[data-seat]`).filter({ hasText: "Ana" });
  await expect(anaSeat.locator("[data-caption]")).toHaveText("Nice", { timeout: 30_000 });
  await expect(anaSeat.locator("[data-caption]")).toBeVisible();
  const remoteLive = sam.locator('div[aria-live="polite"]');
  await expect(remoteLive).toHaveText("Ana: Nice", { timeout: 15_000 });
  await expect(remoteLive).toHaveCount(1);
  expect(await sam.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(sam.locator("[data-flight], [data-motion]")).toHaveCount(0);
  await scan(sam, "table talk bubble");

  // Touch and pointer both act through the real control on the phone project: the trigger and Cancel are tapped, the emote
  // is clicked.
  const hostTrigger = page.locator("[data-talk-trigger]");
  await hostTrigger.tap();
  const hostDialog = page.getByRole("dialog", { name: "Say something" });
  await expect(hostDialog).toBeVisible({ timeout: 10_000 });
  // Touch users dismiss with the Cancel button rather than Escape.
  const cancel = hostDialog.getByRole("button", { name: "Cancel", exact: true });
  await cancel.tap();
  await expect(hostDialog).toHaveCount(0);
  await expect(hostTrigger).toBeEnabled();
  await hostTrigger.tap();
  await expect(hostDialog).toBeVisible({ timeout: 10_000 });
  await hostDialog.getByRole("button", { name: "GG", exact: true }).click();
  await expect(hostDialog).toHaveCount(0);
  await expect(hostTrigger).toBeDisabled({ timeout: 15_000 });
});
