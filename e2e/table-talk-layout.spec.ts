import type { Locator, Page } from "@playwright/test";
import { TALK_EMOTES } from "@dc/contracts";
import { bothProjects, expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";
import { PHONE, playAll, reachHand } from "./support/fold";

// Table talk layout owners (LLD 7 sections 7.1a, 11.2 and 11.3; #168, #204, #277):
// - V7 open-picker 44 px targets at the pinned 390x844 phone reference viewport on every page (emote buttons, Cancel, trigger);
// - E1 both projects (390x844 phone, 1280x720 desktop) compact 44 px talk trigger on the strip row, above the felt, with
//   screenshots for the slice-gate eye check;
// - compact plates at 6 and 10 seats at the pinned 390x844 phone reference viewport on every page: visible one-line bubble
//   inside the table box, clear of every plate and chip, with the allowlisted compact-bubble axe scan once at N=10 in both
//   themes (N=6 keeps layout assertions only).
// Dialog semantics/copy/44 px classes are owned by `TalkPicker.test.tsx`; compact talk caption/title and bubble placement by
// `Seat.test`/`TableScene.test`/`markers.test`; the route's one live region is still the only announcement; the native
// <dialog> focus trap is intentionally unasserted (TT3). The journey e2e/table-talk.spec.ts keeps keyboard/touch/remote
// state/reduced motion and the picker/bubble AX1 scans. Moved tests keep their titles and projects.
test.slow();

const SEATS = "ol[aria-label='Seats at the table'] > li";

async function targetBox(locator: Locator, label: string): Promise<{ width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box, `${label} has a box`).not.toBeNull();
  expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
  return box!;
}

test("V7 the talk trigger, picker emote buttons and Cancel are 44 px targets on the phone project", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the 44 px trigger and open-picker targets are measured at the pinned 390x844 phone viewport");
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await p.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });

  const trigger = ana.locator("[data-talk-trigger]");
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await targetBox(trigger, "talk trigger");
  await trigger.focus();
  await ana.keyboard.press("Enter");
  const dialog = ana.getByRole("dialog", { name: "Say something" });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  for (const emote of TALK_EMOTES) await targetBox(dialog.getByRole("button", { name: emote, exact: true }), `emote ${emote}`);
  await targetBox(dialog.getByRole("button", { name: "Cancel", exact: true }), "talk cancel");
  await ana.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const hostTrigger = page.locator("[data-talk-trigger]");
  await expect(hostTrigger).toBeVisible({ timeout: 30_000 });
  await targetBox(hostTrigger, "host talk trigger");
});

// V7/P4 (#168, #203, #277; LLD 7 sections 7.1a and 11.3): compact plates keep talk in the title and the caption (visually
// hidden, owned by `Seat.test.tsx`) and draw it as a visible aria-hidden one-line bubble inside the table box, clear of
// every plate, at six and ten seats; the ten-seat case scans axe once in both themes (the allowlisted compact bubble
// exception), the six-seat case keeps its layout assertions only, and the route's one live region is still the only
// announcement.
for (const seats of [6, 10]) {
  test(`V7 compact plates at ${seats} seats carry talk text, title and a visible bubble clear of the plates${seats === 10 ? " and pass axe in both themes" : ""}`, async ({ page, device }, testInfo) => {
    onlyInProject(testInfo, "pixel", "the six- and ten-seat compact plate layout is the tightest 390x844 phone layout");
    test.setTimeout(seats * 60_000);
    await page.setViewportSize(PHONE);
    await signInAsHost(page);
    const game = await createGame(page, "Maya", { target: 2 });
    const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Rey", "Jo", "Dee", "Eli"].slice(0, seats - 1);
    const pages: Page[] = [page];
    for (const name of names) {
      const p = await device();
      await p.setViewportSize(PHONE);
      await joinByCode(p, game.code, name);
      pages.push(p);
    }
    await expectPlayers(page, ["Maya", ...names]);
    await page.getByRole("button", { name: "Start game" }).click();
    for (const p of pages) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });

    const ana = pages[1]!;
    const trigger = ana.locator("[data-talk-trigger]");
    await trigger.click();
    const dialog = ana.getByRole("dialog", { name: "Say something" });
    await dialog.getByRole("button", { name: "Good luck", exact: true }).click();
    await expect(trigger).toBeDisabled({ timeout: 15_000 });

    const seat = page.locator(`${SEATS}[data-seat]`).filter({ hasText: "Ana" });
    await expect(seat).toHaveAttribute("data-density", "compact");
    await expect(seat).toHaveAttribute("title", /Good luck/);
    const caption = seat.locator("[data-caption]");
    await expect(caption).toHaveText("Good luck", { timeout: 30_000 });
    await expect(seat.locator("[data-talk]")).toHaveCount(1);

    // The visible bubble: one, aria-hidden, the emote text, inside the table box and overlapping no plate.
    const bubble = page.locator("[data-talk-bubble]");
    await expect(bubble).toHaveCount(1);
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveText("Good luck");
    expect(await bubble.evaluate((el) => el.closest("[aria-hidden='true']") !== null)).toBe(true);
    const geometry = await page.evaluate((selector) => {
      const rect = (el: Element) => el.getBoundingClientRect();
      const box = rect(document.querySelector("[data-seat-list]")!);
      const bubble = document.querySelector<HTMLElement>("[data-talk-bubble]")!;
      const b = rect(bubble);
      const chips = [...document.querySelectorAll("[data-marks] [data-glyph]")].map(rect);
      const plates = [...document.querySelectorAll(selector)].map(rect);
      return {
        inside: b.left >= box.left - 0.5 && b.right <= box.right + 0.5 && b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5,
        overlaps: plates.filter((p) => b.left < p.right && p.left < b.right && b.top < p.bottom && p.top < b.bottom).length,
        chipOverlaps: chips.filter((p) => b.left < p.right && p.left < b.right && b.top < p.bottom && p.top < b.bottom).length,
        untruncated: bubble.scrollWidth <= bubble.clientWidth,
      };
    }, SEATS);
    expect(geometry).toEqual({ inside: true, overlaps: 0, chipOverlaps: 0, untruncated: true });
    await expect(page.locator('[aria-live="polite"]')).toHaveCount(1);
    if (seats === 10) await scan(page, `compact table talk at ${seats} seats`);
  });
}

// #204 E1 and S1 (LLD 7 sections 7.1a and 7.3): the trigger is a compact control beside the standings HUD band, above the
// felt, at the pinned reference viewports 390x844 (phone project) and 1280x720 (desktop project), on the write, hand and judgeReveal screens
// (judgeReveal is plays-first: the band row stays above the plays and the felt; #207 the geometry reads the visible band, never
// the clipped sr-only line). The hand and judgeReveal screenshots at each size are attached to the report for the slice
// gate's eye check. The round setup is `fold.ts`'s.
test("E1 the talk trigger is a compact 44 px control on the strip row, above the felt", async ({ page, device }, testInfo) => {
  bothProjects(testInfo, "the talk trigger strip-row geometry is measured at the pinned 390x844 phone and 1280x720 desktop reference viewports");
  const size = testInfo.project.name === "pixel" ? PHONE : { width: 1280, height: 720 };
  const besideStrip = async (p: Page, label: string): Promise<void> => {
    await p.setViewportSize(size);
    await p.evaluate(() => window.scrollTo(0, 0));
    await expect(p.locator("[data-talk-trigger]")).toBeVisible({ timeout: 30_000 });
    const g = await p.evaluate(() => {
      const box = (sel: string) => {
        const b = document.querySelector(sel)!.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, width: b.width, height: b.height };
      };
      return { trigger: box("[data-talk-trigger]"), strip: box("[data-standings-hud]"), felt: box("[data-felt]"), vw: window.innerWidth };
    });
    const at = `${label} at ${size.width}: ${JSON.stringify(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, typeof v === "number" ? v : Object.values(v).map(Math.round)])))}`;
    expect(g.trigger.width, `${at} trigger width`).toBeGreaterThanOrEqual(44);
    expect(g.trigger.height, `${at} trigger height`).toBeGreaterThanOrEqual(44);
    expect(g.trigger.width, `${at} trigger narrower than half the viewport`).toBeLessThan(g.vw / 2);
    expect(g.trigger.top < g.strip.bottom && g.trigger.bottom > g.strip.top, `${at} trigger on the strip row`).toBe(true);
    expect(g.trigger.bottom, `${at} trigger above the felt`).toBeLessThanOrEqual(g.felt.top + 0.5);
  };
  const shot = async (p: Page, name: string): Promise<void> => {
    await p.setViewportSize(size);
    await p.evaluate(() => window.scrollTo(0, 0));
    await testInfo.attach(`${name}-${size.width}`, { body: await p.screenshot(), contentType: "image/png" });
  };

  const { judge, players } = await reachHand(page, device, 3, size, (pages) => besideStrip(pages[1]!, "write"));
  await besideStrip(players[0]!, "hand");
  await shot(players[0]!, "hand");

  await playAll(judge, players);
  await besideStrip(judge, "judgeReveal");
  await shot(judge, "judgeReveal");
});
