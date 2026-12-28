import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import {
  createGame, gameKeys, joinByCode, openHostConsole, personalLink, registryEntry, seedGameKeys, signInAsHost, writeCards,
} from "./support/game";

test.slow();
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const GONE = '[data-screen="gone"]';
const DEPARTED = '[data-screen="departed"]';
const write = (page: Page) => page.locator('[data-screen="write"]');

const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);

async function waitForScreen(pages: Page[], selector: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (await visible(p, selector)) return (found = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  return found!;
}

async function playNonJudges(pages: Page[]): Promise<void> {
  for (const p of pages) {
    if (!(await visible(p, '[data-screen="hand"]'))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
  }
}

// E-1 (E3, E6, E10): the judge stalls after the reveal; the host passes judging and the next judge picks from the same cards.
// Dialog copy is owned by `HostConsole.test.tsx` (U2).
test("a stalled judge is passed by the host and the next judge picks", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the host console command flow is viewport-neutral; the 390x844 host-console row layout is owned by E-6");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  const pages = [page, ana, sam];
  for (const p of pages) await writeCards(p);
  // Finish writing scrolls into the first round on each device; wait for hand/judgeWait before playing.
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });

  await playNonJudges(pages);
  const before = await waitForScreen(pages, '[data-screen="judgeReveal"]');
  const oldCards = await before.locator('[data-screen="judgeReveal"] [role="radio"]').allInnerTexts();
  expect(oldCards.length).toBeGreaterThan(0);

  await openHostConsole(page);
  await page.getByRole("button", { name: "Pass judging" }).click();
  const dialog = page.getByRole("dialog", { name: "Pass judging?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Pass judging" }).click();

  // A fresh navigation makes every device read the new judge assignment.
  for (const p of pages) await p.goto(`/g/${game.gameId}`);
  let next: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (p !== before && (await visible(p, '[data-screen="judgeReveal"]'))) return (next = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  const nextCards = await next!.locator('[data-screen="judgeReveal"] [role="radio"]').allInnerTexts();
  // Passing judging returns the new judge's own card to their hand, so the reveal keeps every other card in the same
  // order: nextCards must equal oldCards with exactly one entry removed.
  const oneRemoved = oldCards.some((_, i) => JSON.stringify([...oldCards.slice(0, i), ...oldCards.slice(i + 1)]) === JSON.stringify(nextCards));
  expect(oneRemoved).toBe(true);
  await next!.locator('[data-screen="judgeReveal"] [role="radio"]').first().click();
  await next!.getByRole("button", { name: /^Pick "/ }).click();
  // The result only has to appear: no assertions follow that would need it held open, so no trailing hold is added.
  await expect.poll(async () => {
    for (const p of pages) if (await visible(p, "[data-result]")) return true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
});

// E-2 (E5): the old device loses its seat and the console shows the new link. The Auth emulator grants a refresh even
// after `revokeRefreshTokens` (LLD 4 section 6.1), so a reload can keep the old session on its cached lobby (LLD 7 section
// 3.3: a forced refresh that succeeds is not a revocation). The stale `ep` claim is what the server rejects, on the next
// command: `leave` answers NOT_AUTHORIZED/seat_revoked and the device lands on NeedsLink. NeedsLink copy is owned by
// `NeedsLink.test.tsx` (U2).
test("a reissue sends the old device to NeedsLink and shows the new link", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the host console command flow is viewport-neutral; the 390x844 host-console row layout is owned by E-6");
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(await device(), game.code, "Sam");

  const link = await personalLink(ana);
  const second = await device();
  await second.goto(link);
  await expect(second.locator('[data-screen="lobby"]')).toBeVisible();

  await openHostConsole(page);
  await page.getByRole("button", { name: "Reissue link for Ana" }).click();
  const dialog = page.getByRole("dialog", { name: "Reissue link for Ana" });
  await dialog.getByRole("button", { name: "Reissue link" }).click();
  const sheet = page.getByRole("dialog", { name: "New link for Ana" });
  const newLink = (await sheet.locator("[data-new-link]").textContent()) ?? "";
  expect(newLink).toMatch(new RegExp(`/g/${game.gameId}#k=[A-Za-z0-9_-]{22}$`));
  expect(newLink).not.toBe(link);

  await second.getByRole("link", { name: "My seat" }).click();
  await expect(second.locator('[data-screen="me"]')).toBeVisible();
  await second.getByRole("button", { name: "Leave game" }).click();
  await second.getByRole("dialog", { name: "Leave this game?" }).getByRole("button", { name: "Leave" }).click();
  await expect(second.locator('[data-screen="needs-link"]')).toBeVisible({ timeout: 30_000 });
});

// E-3 (E7, WC15): removal clears that device's four key families and leaves another game's keys alone.
test("a mid-game removal clears that device's game keys and shows Departed", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the host console command flow is viewport-neutral; the 390x844 host-console row layout is owned by E-6");
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(write(p)).toBeVisible();

  const other = "ZzYyXxWwVvUuTtSsRrQq";
  await seedGameKeys(sam, game.gameId, other);
  await openHostConsole(page);
  await page.getByRole("button", { name: "Remove Sam" }).click();
  await page.getByRole("dialog", { name: "Remove Sam" }).getByRole("button", { name: "Remove" }).click();
  await expect(sam.locator(DEPARTED)).toBeVisible({ timeout: 30_000 });

  await expect.poll(async () => gameKeys(sam, game.gameId), { timeout: 10_000 }).toEqual({ local: [], session: [] });
  const kept = await sam.evaluate((other) => ({
    local: [`dc.draft.${other}`, `dc.votes.${other}`].every((k) => localStorage.getItem(k) !== null),
    session: [`dc.sel.${other}.1`, `dc.intent.${other}.host`].every((k) => sessionStorage.getItem(k) !== null),
  }), other);
  expect(kept).toEqual({ local: true, session: true });
});

// E-4 (conflict 23 open-tab half, WC15): delete sends every open device to Gone and drops the host's registry entry.
// Gone copy is owned by `Game.test.tsx`/`routes.test.tsx` (U2).
test("a delete sends every open device to Gone and clears the host's registry entry", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the host console command flow is viewport-neutral; the 390x844 host-console row layout is owned by E-6");
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(write(p)).toBeVisible();

  await openHostConsole(page);
  await page.getByRole("button", { name: "Delete game..." }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this game?" });
  await dialog.getByLabel("Room code").fill(game.code);
  await dialog.getByRole("button", { name: "Delete game" }).click();

  for (const p of [page, ana, sam]) await expect(p.locator(GONE)).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => registryEntry(page, game.gameId), { timeout: 15_000 }).toBeNull();
});

// E-5 (6.5a, #162): the host turns Pitch off in the lobby and a seat's Hand has no pitch field. The table-a11y walk (X1)
// covers the host lobby control and the seat hand; the host console screen itself is scanned by a11y. Written here, run
// at the slice gate.
test("the host turns Pitch off in the lobby and a seat's hand has no pitch field", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the host console command flow is viewport-neutral; the 390x844 host-console row layout is owned by E-6");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");

  const pitch = page.getByRole("checkbox", { name: "Pitch" });
  await expect(pitch).toBeChecked();
  // click(), not check()/uncheck(): the box is controlled, so the state flips only after the server round trip.
  await pitch.click();
  await expect(pitch).not.toBeChecked();
  await pitch.click(); // re-ticking sends the current variants with pitch on
  await expect(pitch).toBeChecked();
  await pitch.click();
  await expect(pitch).not.toBeChecked();

  await page.getByRole("button", { name: "Start game" }).click();
  const pages = [page, ana, sam];
  for (const p of pages) await writeCards(p);
  const seat = await waitForScreen(pages, '[data-screen="hand"]');
  await seat.locator('[data-screen="hand"] [role="radio"]').first().click();
  await expect(seat.getByRole("button", { name: /^Play "/ })).toBeVisible();
  await expect(seat.getByLabel(/^pitch/i)).toHaveCount(0);
});
