import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { CONFIRM_BAR, expectAboveConfirmBar, PHONE, reachHand } from "./support/fold";

// #202 (LLD 7 sections 7.1a, 7.3 and 11.2): the hand is one compact row of cards that scrolls sideways inside itself, under
// the table and above the sticky confirm bar. The fold is a phone measure at 390x844, so the spec runs on the Pixel project
// only (the desktop project would repeat the same viewport without touch).
test.slow();
test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "pixel", "the fold is measured on the phone project"));

const ROW = '[data-screen="hand"] [role="radiogroup"]';
const CARDS = `${ROW} [role="radio"]`;
/** The selected card's raise (`-translate-y-1`, already in its box) leaves this much outline outside the box: 3 px plus a 2 px offset. */
const OUTLINE = 5;
/** A compact hand card's width (`w-36`). */
const CARD_WIDTH = 144;

type Box = { top: number; bottom: number; left: number; right: number };
const clientBox = (row: Locator): Promise<Box> => row.evaluate((el) => {
  const box = el.getBoundingClientRect();
  return { top: box.top + el.clientTop, bottom: box.top + el.clientTop + el.clientHeight, left: box.left + el.clientLeft, right: box.left + el.clientLeft + el.clientWidth };
});
const boxOf = (el: Locator): Promise<Box> => el.evaluate((e) => {
  const box = e.getBoundingClientRect();
  return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
});

/** E4: scroll the page so the row's bottom meets the confirm bar's top (or the page top, if the row is already above it). */
async function scrollRowToBar(page: Page): Promise<void> {
  await page.evaluate(({ row, bar }) => {
    window.scrollTo(0, 0);
    const delta = document.querySelector(row)!.getBoundingClientRect().bottom - document.querySelector(bar)!.getBoundingClientRect().top;
    if (delta > 0) window.scrollBy(0, delta);
  }, { row: ROW, bar: CONFIRM_BAR });
}

test("E1-E4 at 390x844 with Pitch on, the seven cards are one row that scrolls inside itself, each reachable above the bar", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  const p = players[0]!;
  await p.evaluate(() => window.scrollTo(0, 0));
  const row = p.locator(ROW);
  const cards = p.locator(CARDS);
  await expect(cards).toHaveCount(7);
  await expect(p.getByLabel(/^pitch/i)).toBeVisible();

  // E1: one row (every top within 1 px), 44 px targets, and the page itself never scrolls sideways.
  const boxes = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((b) => ({ top: b.top, height: b.height })));
  const tops = boxes.map((b) => b.top);
  expect(Math.max(...tops) - Math.min(...tops), `card tops ${tops.map(Math.round).join(", ")}`).toBeLessThanOrEqual(1);
  for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44);
  expect(await p.evaluate(() => document.scrollingElement!.scrollWidth), "page scroll width").toBeLessThanOrEqual(PHONE.width);
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth), "the row scrolls sideways inside itself").toBe(true);
  // Compact cards are 144 px (`w-36`), so more than two show across the row, never one full-width card per row width.
  const rowWidth = await row.evaluate((el) => el.clientWidth);
  for (const w of await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))) {
    expect(w, "card width").toBeLessThanOrEqual(CARD_WIDTH + 0.5);
    expect(w, "card width").toBeLessThan(rowWidth / 2);
  }

  // E4: at one page scroll position the whole row is inside the viewport and above the bar, and the pitch field and Play
  // are in the viewport below the row's bottom (so neither covers it), all at once.
  await scrollRowToBar(p);
  await expectAboveConfirmBar(p, row);
  const together = await p.evaluate(({ rowSel }) => {
    const r = document.querySelector(rowSel)!.getBoundingClientRect();
    const pitch = document.querySelector('[data-confirm-bar] input')!.getBoundingClientRect();
    const play = Array.from(document.querySelectorAll("[data-confirm-bar] button")).find((b) => b.textContent!.startsWith("Play"))!.getBoundingClientRect();
    return { rowTop: r.top, rowBottom: r.bottom, pitchTop: pitch.top, pitchBottom: pitch.bottom, playTop: play.top, playBottom: play.bottom, h: window.innerHeight };
  }, { rowSel: ROW });
  const at = JSON.stringify(Object.fromEntries(Object.entries(together).map(([k, v]) => [k, Math.round(v)])));
  expect(together.rowTop, `row top in the viewport ${at}`).toBeGreaterThanOrEqual(0);
  expect(together.rowBottom, `row bottom inside the viewport ${at}`).toBeLessThanOrEqual(together.h);
  for (const [name, top, bottom] of [["pitch", together.pitchTop, together.pitchBottom], ["Play", together.playTop, together.playBottom]] as const) {
    expect(top, `${name} below the row ${at}`).toBeGreaterThanOrEqual(together.rowBottom - 0.5);
    expect(bottom, `${name} inside the viewport ${at}`).toBeLessThanOrEqual(together.h + 0.5);
  }

  // E2: each card, brought into view inside the row, is fully above the bar and inside the row's client box.
  for (let i = 0; i < 7; i++) {
    await cards.nth(i).evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
    await expectAboveConfirmBar(p, cards.nth(i));
    const [card, client] = await Promise.all([boxOf(cards.nth(i)), clientBox(row)]);
    expect(card.left, `card ${i} left`).toBeGreaterThanOrEqual(client.left - 0.5);
    expect(card.right, `card ${i} right`).toBeLessThanOrEqual(client.right + 0.5);
    expect(card.top, `card ${i} top`).toBeGreaterThanOrEqual(client.top - 0.5);
    expect(card.bottom, `card ${i} bottom`).toBeLessThanOrEqual(client.bottom + 0.5);
  }

  // E3: a selected, focused card's raise and focus outline are not clipped by the row, top or bottom.
  const pick = cards.nth(3);
  await pick.click();
  await expect(pick).toHaveAttribute("aria-checked", "true");
  await pick.focus();
  await scrollRowToBar(p);
  await pick.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
  const [card, client] = await Promise.all([boxOf(pick), clientBox(row)]);
  expect(card.top - OUTLINE, "selected card's outline top").toBeGreaterThanOrEqual(client.top - 0.5);
  expect(card.bottom + OUTLINE, "selected card's outline bottom").toBeLessThanOrEqual(client.bottom + 0.5);
  await expect(p.getByRole("button", { name: /^Play "/ })).toBeInViewport({ ratio: 1 });

  // E3 at the row's ends: the first card's outline at scroll start and the last card's at scroll end are not clipped sideways.
  for (const [i, edge] of [[0, "start"], [6, "end"]] as const) {
    const end = cards.nth(i);
    await end.click();
    await expect(end).toHaveAttribute("aria-checked", "true");
    await end.focus();
    await row.evaluate((el, e) => { el.scrollLeft = e === "start" ? 0 : el.scrollWidth; }, edge);
    const [box, inner] = await Promise.all([boxOf(end), clientBox(row)]);
    if (edge === "start") expect(box.left - OUTLINE, "first card's outline left at scroll start").toBeGreaterThanOrEqual(inner.left - 0.5);
    else expect(box.right + OUTLINE, "last card's outline right at scroll end").toBeLessThanOrEqual(inner.right + 0.5);
  }

  await scan(p, "hand fold");
});

// E5, the strict fold: at scroll 0 the whole row sits above the bar, for every non-judge seat (so the host too, with its
// "Host console" row, whenever the host is not the judge; the first judge is random). #204 and #205 freed the space above the
// table and the screen, but the row still ends below the 192 px confirm bar's top at 390x844 with 4 seats and Pitch on, so
// #206 turns this on once it compacts the bar as in the mockup's hand frame (the pitch field in the dock, Play alone in the bar).
test.fixme("E5 #206 turns this on (compact confirm bar): at 390x844 with Pitch on, every non-judge seat's whole hand row sits above the bar at scroll 0", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  expect(players).toHaveLength(3);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    await expect(p.locator(CARDS)).toHaveCount(7);
    await expectAboveConfirmBar(p, p.locator(ROW));
  }
});
