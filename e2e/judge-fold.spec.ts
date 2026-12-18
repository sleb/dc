import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { holdResult } from "./support/game";
import { CONFIRM_BAR, expectAboveConfirmBar, reachJudging, visibleAboveBar } from "./support/fold";

// #201 (LLD 7 sections 7.1a, 7.4 and 11.2): on the judging screens the plays come first, as compact rows, and the table stays
// on the page under them. The fold is a phone measure at 390x844, so the spec runs on the Pixel project only (the desktop
// project would repeat the same viewport without touch).
test.slow();
test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "pixel", "the fold is measured on the phone project"));

const REVEAL_ROWS = '[data-screen="judgeReveal"] [role="radio"]';
const WAIT_ROWS = '[data-screen="judgingWait"] [data-card][data-submission-id]';
const TABLE = "[data-felt], [data-seat-list]";
const TABBABLE = "a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex='-1'])";

const top = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));

/** E3: the table holds nothing focusable, and the first row is drawn above the table box (the plays come first). */
async function expectPlaysFirst(page: Page, rows: string, label: string): Promise<void> {
  expect(await page.locator(TABLE).locator(TABBABLE).count(), `${label}: focusable inside the table`).toBe(0);
  const [row, felt] = await Promise.all([page.locator(rows).first().boundingBox(), page.locator("[data-felt]").boundingBox()]);
  expect(row!.y + row!.height, `${label}: the first play ends above the table`).toBeLessThanOrEqual(felt!.y);
}

/** E3: Tab from the top of the page reaches the first reveal row through nothing in the table, in visual order. */
async function expectTabOrder(page: Page): Promise<void> {
  await top(page);
  // A screen change focuses its title, and a blur leaves Chromium's sequential-navigation start point there (after the
  // header), so focus the body first: the next Tab is the page's first stop.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
  });
  const path: Array<{ inTable: boolean; y: number; radio: boolean; talk: boolean }> = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate((table) => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null || el === document.body) return null;
      const box = el.getBoundingClientRect();
      return { inTable: el.closest(table) !== null, y: box.top + window.scrollY, radio: el.matches('[data-screen="judgeReveal"] [role="radio"]'), talk: el.matches("[data-talk-trigger]") };
    }, TABLE);
    if (at === null) continue;
    path.push(at);
    if (at.radio) break;
  }
  expect(path.at(-1)?.radio, "Tab reaches a reveal row").toBe(true);
  // #204: the talk trigger is a real stop in the header, before the reveal rows.
  expect(path.some((p) => p.talk), "Tab stops on the talk trigger before the reveal rows").toBe(true);
  expect(path.filter((p) => p.inTable), "no table stop before the reveal rows").toEqual([]);
  const ys = path.map((p) => Math.round(p.y));
  expect(ys, "Tab order follows the visual order").toEqual([...ys].sort((a, b) => a - b));
}

test("E1/E3/E4 at 390x844 with 6 seats and Pitch on, all 5 plays sit above the confirm bar and the table follows them", async ({ page, device }) => {
  const { judge, others } = await reachJudging(page, device, 6);
  await top(judge);
  const rows = judge.locator(REVEAL_ROWS);
  await expect(rows).toHaveCount(5);
  await expect(judge.locator(CONFIRM_BAR)).toBeVisible();
  await expectAboveConfirmBar(judge, rows);
  // Every row keeps its pitch inside the radio and is at least 44 px tall.
  for (const box of await rows.evaluateAll((els) => els.map((el) => ({ h: el.getBoundingClientRect().height, pitch: el.querySelector("[data-pitch]") !== null })))) {
    expect(box.h).toBeGreaterThanOrEqual(44);
    expect(box.pitch).toBe(true);
  }
  await expectPlaysFirst(judge, REVEAL_ROWS, "judgeReveal");
  await expectTabOrder(judge);
  await scan(judge, "judge fold (judgeReveal)");

  const waiting = others[0]!;
  await top(waiting);
  await expect(waiting.locator(WAIT_ROWS)).toHaveCount(5);
  await expectPlaysFirst(waiting, WAIT_ROWS, "judgingWait");
  await scan(waiting, "judge fold (judgingWait)");
});

test("E2 at 390x844 with 10 seats, at least 4 of 9 plays sit above the bar at scroll 0 and each scrolls above it", async ({ page, device }) => {
  const { judge } = await reachJudging(page, device, 10);
  await top(judge);
  const rows = judge.locator(REVEAL_ROWS);
  await expect(rows).toHaveCount(9);
  expect(await visibleAboveBar(judge, rows), "rows above the bar at scroll 0").toBeGreaterThanOrEqual(4);
  for (let i = 0; i < 9; i++) {
    await rows.nth(i).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expectAboveConfirmBar(judge, rows.nth(i));
  }
  await top(judge);
  await expectPlaysFirst(judge, REVEAL_ROWS, "judgeReveal N=10");
  await scan(judge, "judge fold N=10");
});

type Box = { top: number; bottom: number };
const box = (page: Page, sel: string): Promise<Box | null> => page.evaluate((s) => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return r === undefined ? null : { top: r.top, bottom: r.bottom };
}, sel);
const HAND_ROW = '[data-screen="hand"] [role="radiogroup"]';
const PITCH_DOCK = "[data-pitch-dock]";
const TOAST = "[data-result]";

// #216 review (LLD 7 section 7.1): round 2 at 6 seats, with the round-1 result toast up. E5: Dismissed with the hand row
// scrolled clear of the bar, the toast's room goes without moving the row and leaves no blank band above the bar. E6: held up
// from judgeWait into judgeReveal (focus inside), the toast never covers the plays-first screen's in-flow Pick bar, at the
// top of the page or scrolled to its end.
test("E5/E6 round 2 at 6 seats: Dismiss leaves no blank band on the hand, and the held toast never covers Pick", async ({ page, device }) => {
  const { judge, pages } = await reachJudging(page, device, 6);
  await judge.locator(REVEAL_ROWS).first().click();
  await judge.getByRole("button", { name: /^Pick "/ }).click();
  let next: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (await p.locator('[data-screen="judgeWait"]').isVisible()) return (next = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  const hands = pages.filter((p) => p !== next);
  // A non-host seat (the host has the Host console row), on its hand with the toast held up.
  const viewer = hands.find((p) => p !== page)!;
  await Promise.all([holdResult(next!), holdResult(viewer)]);
  await expect(viewer.locator(HAND_ROW)).toBeVisible();

  // E5: scroll the row's bottom to the bar's top, then Dismiss.
  await viewer.evaluate(({ row, bar }) => {
    window.scrollTo(0, 0);
    const delta = document.querySelector(row)!.getBoundingClientRect().bottom - document.querySelector(bar)!.getBoundingClientRect().top;
    if (delta > 0) window.scrollBy(0, delta);
  }, { row: HAND_ROW, bar: CONFIRM_BAR });
  const before = await box(viewer, HAND_ROW);
  await viewer.locator(TOAST).getByRole("button", { name: "Dismiss" }).click();
  await expect(viewer.locator(TOAST)).toHaveCount(0);
  expect(await box(viewer, HAND_ROW), "Dismiss moves nothing in view").toEqual(before);
  await viewer.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const [row, dock, bar, fits] = await Promise.all([box(viewer, HAND_ROW), box(viewer, PITCH_DOCK), box(viewer, CONFIRM_BAR), viewer.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)]);
  const last = dock ?? row;
  expect(fits || bar!.top - last!.bottom <= 32, `blank band above the bar after Dismiss: ${Math.round(bar!.top - last!.bottom)} px`).toBe(true);

  // E6: every hand plays, so the new judge reaches judgeReveal with the toast still held.
  for (const [i, p] of hands.entries()) {
    await p.locator(`${HAND_ROW} [role="radio"]`).first().click();
    await p.getByLabel(/^pitch/i).fill(`Pitch ${i + 1}`);
    await p.getByRole("button", { name: /^Play "/ }).click();
    if (i < hands.length - 1) await expect(p.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  }
  await expect(next!.locator('[data-screen="judgeReveal"]')).toBeVisible({ timeout: 30_000 });
  await expect(next!.locator(TOAST)).toBeVisible();
  for (const at of ["top", "end"] as const) {
    await next!.evaluate((end) => window.scrollTo(0, end ? document.documentElement.scrollHeight : 0), at === "end");
    const [toast, pick] = await Promise.all([box(next!, TOAST), box(next!, CONFIRM_BAR)]);
    const clear = toast!.bottom <= pick!.top + 0.5 || toast!.top >= pick!.bottom - 0.5;
    expect(clear, `toast ${Math.round(toast!.top)}..${Math.round(toast!.bottom)} vs Pick bar ${Math.round(pick!.top)}..${Math.round(pick!.bottom)} (${at})`).toBe(true);
    await expect(next!.locator(TOAST), `the toast stays on screen (${at})`).toBeInViewport();
  }
});
