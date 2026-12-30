import { expect, type Locator, type Page } from "@playwright/test";
import { expectScreen, seedTable, type SeedController } from "./seed";

/** The phone the fold is measured on. */
export const PHONE = { width: 390, height: 844 } as const;
type Viewport = { width: number; height: number };
export const CONFIRM_BAR = "[data-confirm-bar]";

type Row = { top: number; bottom: number };
type Fold = { barTop: number; rows: Row[] };

/** The viewport-relative boxes of every element `rows` matches, and the confirm bar's top (the viewport height without a bar). */
export async function measureFold(page: Page, rows: Locator): Promise<Fold> {
  const barTop = await page.evaluate((sel) => document.querySelector(sel)?.getBoundingClientRect().top ?? window.innerHeight, CONFIRM_BAR);
  const boxes = await rows.evaluateAll((els) => els.map((el) => {
    const box = el.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom };
  }));
  return { barTop, rows: boxes };
}

const above = (row: Row, barTop: number): boolean => row.top >= 0 && row.bottom <= barTop + 0.5;

/** How many of the matched rows are fully visible between the viewport top and the confirm bar at the current scroll. */
export async function visibleAboveBar(page: Page, rows: Locator): Promise<number> {
  const fold = await measureFold(page, rows);
  return fold.rows.filter((row) => above(row, fold.barTop)).length;
}

/** Every matched row sits fully above the confirm bar at the current scroll; the message carries the numbers, never text. */
export async function expectAboveConfirmBar(page: Page, rows: Locator): Promise<void> {
  const fold = await measureFold(page, rows);
  expect(fold.rows.length, "rows to measure").toBeGreaterThan(0);
  const report = fold.rows.map((row, i) => `${i}: ${Math.round(row.top)}..${Math.round(row.bottom)}`).join(", ");
  expect(fold.rows.every((row) => above(row, fold.barTop)), `rows above the bar at ${Math.round(fold.barTop)} (${report})`).toBe(true);
}

/** A 140-character pitch (TEXT_LIMITS.pitch), plain words so it wraps. */
export const LONG_PITCH = "This one is the pick because it is the only card on the table that makes the green card funnier the longer you stare at it, trust me".padEnd(140, "!");

/** A 140-character pitch (TEXT_LIMITS.pitch) with no whitespace, so only long-word wrapping keeps it inside the viewport. */
export const UNBROKEN_PITCH = "x".repeat(140);

export type Judging = { judge: Page; others: Page[]; pages: Page[]; controller: SeedController };

const pagesFor = (table: Awaited<ReturnType<typeof seedTable>>, names: readonly string[]): Page[] => names.map((name) => table.pageOf(name));

/**
 * A game of `n` seats (the host is seated) brought to the judging screens at `viewport` (390x844 by default) with Pitch on
 * (the default), seeded through the emulator helper (no UI join/write): every seat finishes ten `Red card N` texts, then
 * each non-judge plays (`controller.playAll`) with the first 140-character pitch (or `pitch(i)` when given), the others
 * `Pitch N`. Returns the judge (on judgeReveal) and the others (on judgingWait).
 */
export async function reachJudging(page: Page, device: () => Promise<Page>, n: number, viewport: Viewport = PHONE, pitch?: (i: number) => string, cardText?: (i: number) => string): Promise<Judging> {
  const table = await seedTable(page, device, {
    seats: n,
    target: 2,
    phase: "judging",
    prepare: (p) => p.setViewportSize(viewport),
    ...(cardText === undefined ? {} : { cardText: (i) => cardText(i) }),
    pitch: (i) => (pitch ? pitch(i) : i === 0 ? LONG_PITCH : `Pitch ${i + 1}`),
  });
  const judgeName = await table.controller.judgeName();
  const names = await table.controller.nonJudgeNames();
  expect(judgeName, "one judge").not.toBeNull();
  const judge = table.pageOf(judgeName!);
  await expectScreen(judge, "judgeReveal");
  const others = pagesFor(table, names);
  for (const p of others) await expectScreen(p, "judgingWait");
  await expect(judge.locator('[data-screen="judgeReveal"] [role="radio"]')).toHaveCount(n - 1);
  return { judge, others, pages: pagesFor(table, table.names), controller: table.controller };
}

export type Hands = { judge: Page; players: Page[]; pages: Page[]; controller: SeedController };

/**
 * A game of `n` seats (the host is seated) brought to round 1 at `viewport` (390x844 by default) with Pitch on (the
 * default), seeded through the emulator helper (no UI join/write). With `onWrite`, the seats are seeded on the writing
 * screen (their drafts saved and finished through the helper) so `onWrite` runs once every seat is on it; without it the
 * pages open only on the hand/judgeWait screens. Returns the judge (on judgeWait) and the players (on the hand screen,
 * seven cards each).
 */
export async function reachHand(page: Page, device: () => Promise<Page>, n: number, viewport: Viewport = PHONE, onWrite?: (pages: Page[]) => Promise<void>, cardText?: (i: number) => string): Promise<Hands> {
  const base = {
    seats: n,
    target: 2,
    prepare: (p: Page) => p.setViewportSize(viewport),
    ...(cardText === undefined ? {} : { cardText: (i: number) => cardText(i) }),
  } as const;
  let table: Awaited<ReturnType<typeof seedTable>>;
  if (onWrite === undefined) {
    table = await seedTable(page, device, { ...base, phase: "hand" });
  } else {
    table = await seedTable(page, device, { ...base, phase: "writing" });
    const all = pagesFor(table, table.names);
    for (const p of all) await expectScreen(p, "write");
    await onWrite(all);
    await table.controller.writeAll();
  }
  const pages = pagesFor(table, table.names);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  const judgeName = await table.controller.judgeName();
  const names = await table.controller.nonJudgeNames();
  expect(judgeName, "one judge").not.toBeNull();
  const judge = table.pageOf(judgeName!);
  const players = pagesFor(table, names);
  expect(players).toHaveLength(n - 1);
  return { judge, players, pages, controller: table.controller };
}
