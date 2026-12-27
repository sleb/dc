import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { holdResult } from "./support/game";
import { CONFIRM_BAR, expectAboveConfirmBar, PHONE, reachJudging, UNBROKEN_PITCH, visibleAboveBar } from "./support/fold";

// #201 (LLD 7 sections 7.1a, 7.4 and 11.2): on the judging screens the plays come first, as compact rows, and the table stays
// on the page under them. The fold is a phone measure at 390x844, so the spec runs on the Pixel project only (the desktop
// project would repeat the same viewport without touch).
test.slow();
test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "the fold is measured on the phone project"));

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
  // Every row keeps its pitch quote outside the radio, described by it, and is at least 44 px tall.
  for (const box of await rows.evaluateAll((els) => els.map((el) => {
    const quote = el.parentElement?.querySelector("[data-pitch]") ?? null;
    const described = el.getAttribute("aria-describedby");
    return {
      h: el.getBoundingClientRect().height,
      inline: el.querySelector("[data-pitch]") !== null,
      quote: quote?.tagName ?? null,
      described: described !== null && quote !== null && document.getElementById(described) === quote,
    };
  }))) {
    expect(box.h).toBeGreaterThanOrEqual(44);
    expect(box.inline).toBe(false);
    expect(box.quote).toBe("Q");
    expect(box.described).toBe(true);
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

// #239 (LLD 7 sections 7.4 and 11.2): at 390x844 with six seats and every play given an unbroken 140-character pitch, each
// quote sits beside its card (a sibling <q><em> outside the radio, described by it), wraps within its column and stays
// inside the viewport with no sideways scroll; at 320x844 the quote wraps under its card. Light/dark screenshots attach for
// the eye check and axe passes in both schemes.
test("E7 at 390x844 with 5 plays of unbroken 140-character pitches, quotes sit beside their cards and wrap under at 320x844", async ({ page, device }, testInfo) => {
  const { judge, others } = await reachJudging(page, device, 6, PHONE, () => UNBROKEN_PITCH);
  const measure = (p: Page, sel: string) => p.evaluate((s) => [...document.querySelectorAll<HTMLElement>(s)].map((card) => {
    const row = card.parentElement!;
    const quote = row.querySelector<HTMLElement>("[data-pitch]");
    const c = card.getBoundingClientRect();
    const q = quote?.getBoundingClientRect();
    const described = card.getAttribute("aria-describedby");
    return {
      card: { top: c.top, bottom: c.bottom, left: c.left, right: c.right },
      quote: q ? { top: q.top, bottom: q.bottom, left: q.left, right: q.right } : null,
      tag: quote?.tagName ?? null,
      text: quote?.textContent ?? null,
      described: described !== null && quote !== null && document.getElementById(described) === quote,
      inline: card.querySelector("[data-pitch]") !== null,
      quoteOverflow: quote !== null && quote.scrollWidth > quote.clientWidth + 1,
      scrollWidth: document.scrollingElement!.scrollWidth,
      innerWidth: window.innerWidth,
    };
  }), sel);
  await top(judge);
  const rows = judge.locator(REVEAL_ROWS);
  await expect(rows).toHaveCount(5);
  await expect(judge.locator('[data-screen="judgeReveal"] [data-pitch]')).toHaveCount(5);
  const beside = await measure(judge, REVEAL_ROWS);
  expect(beside).toHaveLength(5);
  for (const [i, row] of beside.entries()) {
    expect(row.tag, `${i} quote element`).toBe("Q");
    expect(row.text, `${i} raw quote text`).toBe(UNBROKEN_PITCH);
    expect(row.described, `${i} described by quote`).toBe(true);
    expect(row.inline, `${i} quote outside radio`).toBe(false);
    expect(row.quote, `${i} quote box`).not.toBeNull();
    expect(row.quote!.left, `${i} quote beside card`).toBeGreaterThanOrEqual(row.card.right - 0.5);
    expect(row.quote!.left, `${i} quote inside viewport left`).toBeGreaterThanOrEqual(0);
    expect(row.quote!.right, `${i} quote inside viewport right`).toBeLessThanOrEqual(row.innerWidth + 0.5);
    expect(row.quoteOverflow, `${i} quote overflow`).toBe(false);
    expect(row.quote!.top, `${i} quote shares row band`).toBeLessThan(row.card.bottom);
    expect(row.card.top, `${i} card shares row band`).toBeLessThan(row.quote!.bottom);
    expect(row.card.bottom - row.card.top, `${i} card height`).toBeGreaterThanOrEqual(44);
  }
  expect(beside[0]!.scrollWidth, "no sideways scroll at 390").toBeLessThanOrEqual(beside[0]!.innerWidth);

  const waiting = others[0]!;
  await top(waiting);
  await expect(waiting.locator(WAIT_ROWS)).toHaveCount(5);
  const waitRows = await measure(waiting, WAIT_ROWS);
  expect(waitRows).toHaveLength(5);
  for (const [i, row] of waitRows.entries()) {
    expect(row.tag, `${i} waiting quote element`).toBe("Q");
    expect(row.text, `${i} waiting raw quote text`).toBe(UNBROKEN_PITCH);
    expect(row.described, `${i} waiting described by quote`).toBe(true);
    expect(row.inline, `${i} waiting quote outside card`).toBe(false);
    expect(row.quote!.left, `${i} waiting quote beside card`).toBeGreaterThanOrEqual(row.card.right - 0.5);
    expect(row.quote!.left, `${i} waiting quote inside viewport left`).toBeGreaterThanOrEqual(0);
    expect(row.quote!.right, `${i} waiting quote inside viewport right`).toBeLessThanOrEqual(row.innerWidth + 0.5);
    expect(row.quoteOverflow, `${i} waiting quote overflow`).toBe(false);
    expect(row.quote!.top, `${i} waiting quote shares row band`).toBeLessThan(row.card.bottom);
    expect(row.card.top, `${i} waiting card shares row band`).toBeLessThan(row.quote!.bottom);
  }
  expect(waitRows[0]!.scrollWidth, "no sideways scroll on judgingWait").toBeLessThanOrEqual(waitRows[0]!.innerWidth);

  await judge.emulateMedia({ reducedMotion: "reduce" });
  for (const scheme of ["light", "dark"] as const) {
    await judge.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const shot = testInfo.outputPath(`pitch quote ${scheme} at 390x844.png`);
    await judge.screenshot({ path: shot });
    await testInfo.attach(`pitch quote ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
  }
  await judge.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  await scan(judge, "pitch quote judgeReveal at 390x844");

  await judge.setViewportSize({ width: 320, height: 844 });
  await top(judge);
  const wrapped = await measure(judge, REVEAL_ROWS);
  expect(wrapped).toHaveLength(5);
  for (const [i, row] of wrapped.entries()) {
    expect(row.quote, `${i} narrow quote box`).not.toBeNull();
    expect(row.quote!.top, `${i} quote under card`).toBeGreaterThanOrEqual(row.card.bottom - 0.5);
    expect(row.quote!.right, `${i} narrow quote inside viewport right`).toBeLessThanOrEqual(320.5);
    expect(row.card.bottom - row.card.top, `${i} narrow card height`).toBeGreaterThanOrEqual(44);
  }
  expect(wrapped[0]!.scrollWidth, "no sideways scroll at 320").toBeLessThanOrEqual(320);
});

// #252 (LLD 7 sections 7.4 and 11.2): Pitch is on but the first non-judge plays with a blank pitch, so their own play has
// no quote. On both reveal screens that card fills its row instead of sitting at 144 px; on judgingWait the viewer's own
// long card keeps the Yours chip unshrunk on one line beside wrapped text. Pitched rows keep their 144 px card and quote
// beside at 390x844 and wrap under at both reveal screens at 320x844, with no sideways scroll and axe green at both widths.
test("#252 at 390x844 and 320x844 unquoted reveal cards fill the row, Yours stays one line, pitched rows keep the 144 px card and wrap under", async ({ page, device }) => {
  const cardText = (i: number) => `An apology typed in Notes ${String(i).padStart(2, "0")} that goes on long enough to wrap over several lines`;
  const { judge, others } = await reachJudging(page, device, 4, PHONE, (i) => (i === 0 ? "" : UNBROKEN_PITCH), cardText);
  const waiting = others[0]!;
  const measure = (p: Page, sel: string) => p.evaluate((s) => [...document.querySelectorAll<HTMLElement>(s)].map((card) => {
    const row = card.parentElement!;
    const quote = row.querySelector<HTMLElement>("[data-pitch]");
    const c = card.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const q = quote?.getBoundingClientRect();
    const you = card.querySelector<HTMLElement>("[data-you]");
    const y = you?.getBoundingClientRect();
    const text = card.querySelector<HTMLElement>("[data-card-text]")!;
    const describedBy = card.getAttribute("aria-describedby");
    return {
      card: { left: c.left, right: c.right, top: c.top, bottom: c.bottom, width: c.width },
      rowWidth: r.width,
      quote: q ? { id: quote!.id, left: q.left, right: q.right, top: q.top, bottom: q.bottom } : null,
      describedBy,
      described: describedBy !== null && quote !== null && document.getElementById(describedBy) === quote,
      you: y ? { width: y.width, height: y.height } : null,
      textWidth: text.getBoundingClientRect().width,
      textLength: [...(text.textContent ?? "")].length,
      scrollWidth: document.scrollingElement!.scrollWidth,
      innerWidth: window.innerWidth,
    };
  }), sel);
  type Row = Awaited<ReturnType<typeof measure>>[number];
  const expectFull = (row: Row, label: string) => {
    expect(row.quote, `${label}: no quote`).toBeNull();
    expect(row.describedBy, `${label}: raw aria-describedby absent`).toBeNull();
    expect(row.described, `${label}: no dangling description`).toBe(false);
    expect(row.card.width, `${label}: card fills the row width`).toBeGreaterThanOrEqual(row.rowWidth - 1);
    expect(row.textLength, `${label}: 80-code-point text`).toBe(80);
  };
  const expectPitchedBeside = (row: Row, label: string) => {
    expect(row.quote, `${label}: quote box`).not.toBeNull();
    expect(row.describedBy, `${label}: raw aria-describedby present`).not.toBeNull();
    expect(row.describedBy, `${label}: raw aria-describedby non-empty`).not.toBe("");
    expect(row.quote!.id, `${label}: quote id`).not.toBe("");
    expect(row.describedBy, `${label}: raw aria-describedby names quote`).toBe(row.quote!.id);
    expect(row.described, `${label}: described by quote`).toBe(true);
    expect(row.card.width, `${label}: card width`).toBeGreaterThanOrEqual(143.5);
    expect(row.card.width, `${label}: card width`).toBeLessThanOrEqual(144.5);
    expect(row.quote!.left, `${label}: quote beside card`).toBeGreaterThanOrEqual(row.card.right - 0.5);
    expect(row.quote!.right, `${label}: quote inside viewport`).toBeLessThanOrEqual(row.innerWidth + 0.5);
    expect(row.quote!.top, `${label}: quote shares row band with card`).toBeLessThan(row.card.bottom);
    expect(row.card.top, `${label}: card shares row band with quote`).toBeLessThan(row.quote!.bottom);
    expect(row.textLength, `${label}: 80-code-point text`).toBe(80);
  };
  const expectWrappedAt320 = (rows: Row[], label: string) => {
    expect(rows).toHaveLength(3);
    for (const [i, row] of rows.entries()) {
      if (row.quote === null) {
        expectFull(row, `${label} row ${i}`);
        continue;
      }
      expect(row.quote.top, `${label} row ${i}: quote under card`).toBeGreaterThanOrEqual(row.card.bottom - 0.5);
      expect(row.quote.right, `${label} row ${i}: quote inside viewport`).toBeLessThanOrEqual(320.5);
      expect(row.card.width, `${label} row ${i}: card still 144 px`).toBeGreaterThanOrEqual(143.5);
      expect(row.card.width, `${label} row ${i}: card still 144 px`).toBeLessThanOrEqual(144.5);
      expect(row.describedBy, `${label} row ${i}: aria-describedby still names quote`).toBe(row.quote.id);
      expect(row.textLength, `${label} row ${i}: 80-code-point text`).toBe(80);
    }
    expect(rows[0]!.scrollWidth, `${label}: no sideways scroll at 320`).toBeLessThanOrEqual(320);
  };

  await top(waiting);
  const waitRows = await measure(waiting, WAIT_ROWS);
  expect(waitRows).toHaveLength(3);
  const own = waitRows.filter((r) => r.you !== null);
  expect(own).toHaveLength(1);
  expectFull(own[0]!, "judgingWait own card");
  expect(own[0]!.you!.height, "Yours chip one line").toBeLessThanOrEqual(32);
  expect(own[0]!.you!.width, "Yours chip horizontal").toBeGreaterThan(own[0]!.you!.height);
  expect(own[0]!.textWidth, "own card text not crushed").toBeGreaterThan(180);
  for (const [i, row] of waitRows.entries()) {
    if (row.you !== null) continue;
    expectPitchedBeside(row, `judgingWait row ${i}`);
  }
  expect(waitRows[0]!.scrollWidth, "no sideways scroll on judgingWait at 390").toBeLessThanOrEqual(waitRows[0]!.innerWidth);
  await scan(waiting, "judgingWait unquoted card at 390 (#252)");

  await top(judge);
  const judgeRows = await measure(judge, REVEAL_ROWS);
  expect(judgeRows).toHaveLength(3);
  const fullJudge = judgeRows.filter((r) => r.quote === null);
  expect(fullJudge).toHaveLength(1);
  expectFull(fullJudge[0]!, "judgeReveal unpitched card");
  for (const [i, row] of judgeRows.entries()) {
    if (row.quote === null) continue;
    expectPitchedBeside(row, `judgeReveal row ${i}`);
  }
  expect(judgeRows[0]!.scrollWidth, "no sideways scroll on judgeReveal at 390").toBeLessThanOrEqual(judgeRows[0]!.innerWidth);
  await scan(judge, "judgeReveal unquoted card at 390 (#252)");

  await waiting.setViewportSize({ width: 320, height: 844 });
  await top(waiting);
  expectWrappedAt320(await measure(waiting, WAIT_ROWS), "narrow judgingWait");
  await scan(waiting, "judgingWait unquoted card at 320 (#252)");

  await judge.setViewportSize({ width: 320, height: 844 });
  await top(judge);
  expectWrappedAt320(await measure(judge, REVEAL_ROWS), "narrow judgeReveal");
  await scan(judge, "judgeReveal unquoted card at 320 (#252)");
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
