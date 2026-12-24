// The fold at a phone viewport (#201, LLD 7 sections 7.1a and 11.2): which rows sit fully above the sticky confirm bar, and
// round setups that bring N seats to the hand (#202) or the judging screens with Pitch on.
import { expect, type Locator, type Page } from "@playwright/test";
import { createGame, joinByCode, signInAsHost, writeCards } from "./game";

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

export type Judging = { judge: Page; others: Page[]; pages: Page[] };

/**
 * A game of `n` seats (the host is seated) brought to the judging screens at `viewport` (390x844 by default) with Pitch on
 * (the default): everyone writes the ten `Red card N` texts, then each non-judge plays (`playAll`). Returns the judge (on
 * judgeReveal) and the others (on judgingWait).
 */
export async function reachJudging(page: Page, device: () => Promise<Page>, n: number, viewport: Viewport = PHONE, pitch?: (i: number) => string, cardText?: (i: number) => string): Promise<Judging> {
  const { judge, players, pages } = await reachHand(page, device, n, viewport, undefined, cardText);
  await playAll(judge, players, pitch);
  return { judge, others: players, pages };
}

/**
 * Each player on the hand screen plays its first card with a short pitch, except the first with the 140-character pitch (or
 * `pitch(i)` when given), each waiting for its submitted screen; then the judge is on judgeReveal with one row per play and
 * the players on judgingWait.
 */
export async function playAll(judge: Page, players: Page[], pitch?: (i: number) => string): Promise<void> {
  for (const [i, p] of players.entries()) {
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByLabel(/^pitch/i).fill(pitch ? pitch(i) : i === 0 ? LONG_PITCH : `Pitch ${i + 1}`);
    await p.getByRole("button", { name: /^Play "/ }).click();
    if (i < players.length - 1) await expect(p.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  }
  await expect(judge.locator('[data-screen="judgeReveal"]')).toBeVisible({ timeout: 30_000 });
  for (const p of players) await expect(p.locator('[data-screen="judgingWait"]')).toBeVisible({ timeout: 30_000 });
  await expect(judge.locator('[data-screen="judgeReveal"] [role="radio"]')).toHaveCount(players.length);
}

export type Hands = { judge: Page; players: Page[]; pages: Page[] };

/**
 * A game of `n` seats (the host is seated) brought to round 1 at `viewport` (390x844 by default) with Pitch on (the
 * default): everyone writes the ten `Red card N` texts. `onWrite`, if given, runs once every seat is on the write screen.
 * Returns the judge (on judgeWait) and the players (on the hand screen, seven cards each).
 */
export async function reachHand(page: Page, device: () => Promise<Page>, n: number, viewport: Viewport = PHONE, onWrite?: (pages: Page[]) => Promise<void>, cardText?: (i: number) => string): Promise<Hands> {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const joined: Page[] = [];
  for (let i = 1; i < n; i++) {
    const p = await device();
    p.setDefaultTimeout(30_000);
    await joinByCode(p, game.code, `P${i}`);
    joined.push(p);
  }
  const pages = [page, ...joined];
  for (const p of pages) await expect(p.locator("ol[aria-label='Seats at the table'] > li")).toHaveCount(n, { timeout: 30_000 });
  await page.getByRole("button", { name: "Start game" }).click();
  if (onWrite !== undefined) {
    for (const p of pages) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
    await onWrite(pages);
  }
  // One writer at a time: the seats share one IP, and the per-IP rate buckets with it.
  for (const p of pages) await writeCards(p, cardText);
  for (const p of pages) await p.setViewportSize(viewport);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  let judge: Page | undefined;
  const players: Page[] = [];
  for (const p of pages) {
    if (await p.locator('[data-screen="judgeWait"]').isVisible()) judge = p;
    else players.push(p);
  }
  expect(judge, "one judge").toBeDefined();
  expect(players).toHaveLength(n - 1);
  return { judge: judge!, players, pages };
}
