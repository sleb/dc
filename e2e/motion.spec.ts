import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost, writeCards } from "./support/game";

// MO19 and MO20 (#163; LLD 7 section 7.1a, Transitions): the round start on three phones. Each page that lands on the hand sees
// seven deal flights and one green flip; the judge's page sees the flip and no flights; afterwards nothing is left running. Under
// reduced motion the same end state arrives with no flight and no flip. The counters are a MutationObserver installed before the page
// loads; they log counts only, never card text.
test.slow();

const COUNTERS = `(() => {
  const w = window;
  w.__motion = { deal: 0, flip: 0 };
  const count = (node) => {
    if (!(node instanceof Element)) return;
    const hit = (el, sel) => el.matches(sel) ? 1 : 0;
    w.__motion.deal += hit(node, '[data-flight="deal"]') + node.querySelectorAll('[data-flight="deal"]').length;
    w.__motion.flip += hit(node, '[data-motion="green-flip"]') + node.querySelectorAll('[data-motion="green-flip"]').length;
  };
  const start = () => new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(count))).observe(document, { childList: true, subtree: true });
  start();
})();`;

type Counts = { deal: number; flip: number };
const counts = (page: Page): Promise<Counts> => page.evaluate(() => (window as unknown as { __motion: Counts }).__motion);

async function arm(page: Page, reduced: boolean): Promise<void> {
  await page.addInitScript(COUNTERS);
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
}

async function roundStart(host: Page, ana: Page, sam: Page, reduced: boolean) {
  const pages = [host, ana, sam];
  await signInAsHost(host);
  const game = await createGame(host, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await host.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  const landing = '[data-screen="hand"], [data-screen="judgeWait"]';
  for (const p of pages) await expect(p.locator(landing)).toBeVisible({ timeout: 30_000 });
  for (const p of pages) {
    const onHand = await p.locator('[data-screen="hand"]').isVisible();
    const seen = await counts(p);
    expect(seen.flip, "one green flip per page").toBe(reduced ? 0 : 1);
    expect(seen.deal, onHand ? "seven deal flights" : "the judge is dealt nothing").toBe(reduced || !onHand ? 0 : 7);
    // Nothing is left behind: no flight, no flip node, no running animation.
    await expect(p.locator("[data-flight], [data-motion]")).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => p.evaluate(() => document.getAnimations().length), { timeout: 10_000 }).toBe(0);
    if (onHand) await expect(p.locator('[data-screen="hand"] [role="radio"]')).toHaveCount(7);
    const felt = (await p.locator("[data-felt] [data-felt-green]").textContent())!.trim();
    expect(felt.length).toBeGreaterThan(0);
    await expect(p.locator('[data-screen] section[aria-label="Green card"] [data-card]')).toContainText(felt);
    // The live-region line is not asserted here: it is spoken for a remote change only (LLD 7 section 9.2), so the seat whose own
    // "Finish writing" closed the phase hears nothing, and any later view clears it. `Game.test.tsx` MO15 proves the line is the same with reduced motion on and off.
  }
}

test("MO19 the round start deals seven cards per player and flips the green card once", async ({ page, device }) => {
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await arm(p, false);
  await roundStart(page, ana, sam, false);
});

test("MO20 reduced motion shows the same end state with no flight and no flip", async ({ page, device }) => {
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await arm(p, true);
  await roundStart(page, ana, sam, true);
});
