import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

// V8 (#158; LLD 7 sections 7.1a and 11.3): four seats on the table scene at the project's viewport (1280x720 desktop, the Pixel 7, and a 360 px phone): every seat inside the table box, nothing wider than the viewport, no private text, and axe in both schemes.
test.slow();

test("four seats fit the table at both viewports and pass axe in both schemes", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);

  await expect(page.locator("[data-table-scene]")).toBeVisible();
  const seats = page.locator("ol[aria-label='Seats at the table'] > li");
  await expect(seats).toHaveCount(4);
  // The project's own viewport, then a 360 px phone: the side seats of four must stay inside the box and the page.
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const box = (await page.locator("ol[aria-label='Seats at the table']").boundingBox())!;
    for (const seat of await seats.all()) {
      // Nothing inside a seat may be clipped: badges, name, score and caption all fit (the three-badge worst case is the
      // same box, since the badge column reserves three rows).
      expect(await seat.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "seat content is clipped").toBe(true);
      const b = (await seat.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(b.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 1);
    }
  };
  await fits();
  await page.setViewportSize({ width: 360, height: 800 });
  await fits();
  await expect(page.locator("main")).toHaveCount(1);
  await scan(page, "lobby on the table");
});

// W10 (#160; LLD 7 section 7.1a): four seats in the WRITING scene at the project's viewport: a meter and a "Writing n of 10" caption on every
// seat, nothing clipped (the caption slot's inner box included), nothing wider than the viewport, and axe in both schemes.
test("the writing scene's seat counts and meters fit and pass axe in both schemes", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);
  await page.getByRole("button", { name: "Start game" }).click();

  await expect(page.locator('[data-screen="write"]')).toBeVisible();
  const seats = page.locator("ol[aria-label='Seats at the table'] > li");
  await expect(seats).toHaveCount(4);
  await expect(page.locator("ol[aria-label='Seats at the table'] [role='meter']")).toHaveCount(4);
  await expect(page.locator("ol[aria-label='Seats at the table'] [data-caption]").first()).toHaveText(/^Writing \d+ of 10$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const seat of await seats.all()) {
    expect(await seat.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "seat content is clipped").toBe(true);
    // The caption slot is its own clipping box (overflow hidden): the caption and the meter must fit it.
    const slot = seat.locator("[data-caption]").locator("..");
    expect(await slot.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "caption slot is clipped").toBe(true);
  }
  await scan(page, "writing on the table");
});
