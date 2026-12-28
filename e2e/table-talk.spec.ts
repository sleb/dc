import type { Locator, Page } from "@playwright/test";
import { TALK_EMOTES } from "@dc/contracts";
import { bothProjects, expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";
import { PHONE, playAll, reachHand } from "./support/fold";

// V7 (#168; LLD 7 sections 7.1a, 9.1, 9.2 and 11.3): the table talk picker in a real browser on the phone project. One 44 px
// native "Say something" trigger for seated players on every live table screen, the existing Dialog sheet of eight
// TALK_EMOTES buttons with no text field, keyboard reachability, focus trap/return, axe, both touch and pointer activation,
// the remote announcement and bubble, and the reduced-motion static bubble. Written, typechecked and linted in 6.11; runs
// at the batch PR's slice gate with the emulator harness.
test.slow();

const SEATS = "ol[aria-label='Seats at the table'] > li";

async function targetBox(locator: Locator, label: string): Promise<{ width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box, `${label} has a box`).not.toBeNull();
  expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
  return box!;
}

async function tabTo(page: Page, target: Locator, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab did not reach ${String(target)} within ${max} presses`);
}

test("V7 the talk picker is keyboard and touch reachable, 44 px, axe clean and announces one remote line", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the talk picker 44 px layout and pointer+touch activation are measured on the phone project");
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
  await expect(trigger).toHaveText("Say something");
  expect(await trigger.evaluate((el) => el.tagName)).toBe("BUTTON");
  await targetBox(trigger, "talk trigger");

  // Keyboard opens the existing dialog; focus is trapped inside it; Escape closes and returns focus to the trigger.
  await trigger.focus();
  await ana.keyboard.press("Enter");
  const dialog = ana.getByRole("dialog", { name: "Say something" });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.locator("[data-talk-emote]")).toHaveCount(TALK_EMOTES.length);
  await expect(dialog.getByRole("button")).toHaveCount(TALK_EMOTES.length + 1);
  for (const emote of TALK_EMOTES) {
    const button = dialog.getByRole("button", { name: emote, exact: true });
    await expect(button).toBeVisible();
    expect(await button.evaluate((el) => el.tagName)).toBe("BUTTON");
    await targetBox(button, `emote ${emote}`);
  }
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  expect(await dialog.locator("input, textarea, select, [contenteditable]").count()).toBe(0);
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  // Chromium's modal dialog can cycle focus through document.body for one Tab step; the trap invariant is that focus
  // never reaches the trigger or a background field outside the dialog. Visit every control and allow body between cycles.
  const focusInfo = () =>
    ana.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const openDialog = document.querySelector<HTMLDialogElement>("dialog[open]");
      return {
        tag: el?.tagName ?? "",
        body: el === document.body,
        inDialog: openDialog !== null && el !== null && openDialog.contains(el),
        emote: el?.getAttribute("data-talk-emote") ?? null,
        text: el?.textContent?.trim() ?? "",
      };
    });
  const visited = new Set<string>();
  const record = async (label: string): Promise<void> => {
    const focused = await focusInfo();
    expect(focused.body || focused.inDialog, `${label}: focus escaped the dialog to ${focused.tag} (${focused.text})`).toBe(true);
    if (focused.inDialog) {
      if (focused.emote !== null) visited.add(focused.emote);
      else if (focused.text === "Cancel") visited.add("Cancel");
    }
    await expect(dialog).toBeVisible();
  };
  for (let i = 0; i < 14; i++) {
    await ana.keyboard.press("Tab");
    await record(`Tab ${i + 1}`);
  }
  expect([...TALK_EMOTES, "Cancel"].filter((label) => !visited.has(label))).toEqual([]);
  expect([...visited].sort()).toEqual([...TALK_EMOTES, "Cancel"].sort());
  for (let i = 0; i < 11; i++) {
    await ana.keyboard.press("Shift+Tab");
    await record(`Shift+Tab ${i + 1}`);
  }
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
  await expect(trigger).toHaveText("You said: Nice");

  // Remote viewer: the bubble shows the emote statically under reduced motion, with one route live-region line.
  const anaSeat = sam.locator(`${SEATS}[data-seat]`).filter({ hasText: "Ana" });
  await expect(anaSeat.locator("[data-caption]")).toHaveText("Nice", { timeout: 30_000 });
  await expect(anaSeat.locator("[data-caption]")).toBeVisible();
  await expect(sam.locator('div[aria-live="polite"].sr-only')).toHaveText("Ana: Nice", { timeout: 15_000 });
  expect(await sam.evaluate(() => document.getAnimations().length)).toBe(0);
  await expect(sam.locator("[data-flight], [data-motion]")).toHaveCount(0);
  await scan(sam, "table talk bubble");

  // Touch and pointer both act through the real control on the phone project: the trigger and Cancel are tapped, the emote
  // is clicked.
  const hostTrigger = page.locator("[data-talk-trigger]");
  await targetBox(hostTrigger, "host talk trigger");
  await hostTrigger.tap();
  const hostDialog = page.getByRole("dialog", { name: "Say something" });
  await expect(hostDialog).toBeVisible({ timeout: 10_000 });
  // Touch users dismiss with the 44 px Cancel button rather than Escape.
  const cancel = hostDialog.getByRole("button", { name: "Cancel", exact: true });
  await targetBox(cancel, "talk cancel");
  await cancel.tap();
  await expect(hostDialog).toHaveCount(0);
  await expect(hostTrigger).toBeEnabled();
  await expect(hostTrigger).toHaveText("Say something");
  await hostTrigger.tap();
  await expect(hostDialog).toBeVisible({ timeout: 10_000 });
  await hostDialog.getByRole("button", { name: "GG", exact: true }).click();
  await expect(hostDialog).toHaveCount(0);
  await expect(hostTrigger).toBeDisabled({ timeout: 15_000 });
  await expect(hostTrigger).toHaveText("You said: GG");
});

// V7/P4 (#168, #203; LLD 7 sections 7.1a and 11.3): compact plates keep talk as sr-only caption text and in the title and now
// also draw it as a visible aria-hidden one-line bubble inside the table box, clear of every plate, at six and ten seats;
// the ten-seat case scans axe once in both themes (the allowlisted compact bubble exception), the six-seat case keeps its
// layout assertions only, and the route's one live region is still the only announcement.
for (const seats of [6, 10]) {
  test(`V7 compact plates at ${seats} seats carry talk text, title and a visible bubble clear of the plates${seats === 10 ? " and pass axe in both themes" : ""}`, async ({ page, device }, testInfo) => {
    onlyInProject(testInfo, "pixel", "the six- and ten-seat compact plate layout is the tightest phone layout");
    test.setTimeout(seats * 60_000);
    await signInAsHost(page);
    const game = await createGame(page, "Maya", { target: 2 });
    const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Rey", "Jo", "Dee", "Eli"].slice(0, seats - 1);
    const pages: Page[] = [page];
    for (const name of names) {
      const p = await device();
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
    expect(await caption.evaluate((el) => el.classList.contains("sr-only"))).toBe(true);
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
    await expect(page.locator('div[aria-live="polite"].sr-only')).toHaveCount(1);
    if (seats === 10) await scan(page, `compact table talk at ${seats} seats`);
  });
}

// #204 E1 and S1 (LLD 7 sections 7.1a and 7.3): the trigger is a compact control beside the standings HUD band, above the
// felt, at 390x844 (the phone project) and 1280x800 (the desktop project), on the write, hand and judgeReveal screens
// (judgeReveal is plays-first: the band row stays above the plays and the felt; #207 the geometry reads the visible band, never
// the clipped sr-only line). The hand and judgeReveal screenshots at each size are attached to the report for the slice
// gate's eye check. The round setup is `fold.ts`'s.
test("E1 the talk trigger is a compact 44 px control on the strip row, above the felt", async ({ page, device }, testInfo) => {
  bothProjects(testInfo, "the talk trigger strip-row geometry is measured at 390x844 on the phone project and 1280x800 on the desktop project");
  const size = testInfo.project.name === "pixel" ? PHONE : { width: 1280, height: 800 };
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
