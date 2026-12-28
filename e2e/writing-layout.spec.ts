import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

// #235/#277 (LLD 7 sections 6.3, 7.2, 7.3, 10.1 and 11.2): the compact writing screen keeps Finish writing in the viewport
// at scroll 0 and at the page bottom with 0 and 10 cards written. "Still to go: N red" is the header bar's subtitle (#228).
// Saved is the header status chip, the red-count heading and Others writing list are gone. The confirm region's sticky
// class and bottom pin are owned by `Write.test.tsx` (W1); axe on the writing scene is owned by table-a11y, and viewport
// screenshots attach at 390x844 for the eye check (no pixel diff).
test.slow();
test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "the writing layout spec sets its own 390x844 viewport"));

const PHONE = { width: 390, height: 844 };
const WRITE = '[data-screen="write"]';

async function expectStickyFinish(page: Page, stillToGo: string): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, 0));
  const region = page.locator(`${WRITE} [data-confirm-region]`);
  const bar = page.locator(`${WRITE} [data-confirm-bar]`);
  await expect(region).toBeVisible();
  await expect(bar).toBeVisible();
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeVisible();
  const still = page.locator("[data-scene-bar] [data-scene-subtitle]");
  await expect(still).toHaveText(stillToGo);
  const geometry = await page.evaluate(() => {
    const screen = document.querySelector<HTMLElement>('[data-screen="write"]')!;
    const region = screen.querySelector<HTMLElement>("[data-confirm-region]")!;
    const bar = region.querySelector<HTMLElement>("[data-confirm-bar]")!;
    const button = [...bar.querySelectorAll("button")].find((el) => (el.textContent ?? "").trim() === "Finish writing")!;
    const still = document.querySelector<HTMLElement>("[data-scene-bar] [data-scene-subtitle]")!;
    const rb = region.getBoundingClientRect();
    const bb = button.getBoundingClientRect();
    const sb = still.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      viewport: { width: innerWidth, height: innerHeight },
      region: { top: rb.top, bottom: rb.bottom, left: rb.left, right: rb.right },
      button: { top: bb.top, bottom: bb.bottom, left: bb.left, right: bb.right },
      still: { top: sb.top, bottom: sb.bottom, text: (still.textContent ?? "").trim() },
      stillInRegion: region.contains(still),
    };
  });
  expect(geometry.scrollY, "starts at scroll 0").toBe(0);
  expect(geometry.region.top, "region top in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.region.bottom, "region bottom in viewport").toBeLessThanOrEqual(geometry.viewport.height + 0.5);
  expect(geometry.region.left, "region left in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.region.right, "region right in viewport").toBeLessThanOrEqual(geometry.viewport.width + 0.5);
  expect(geometry.button.top, "Finish top in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.button.bottom, "Finish bottom in viewport").toBeLessThanOrEqual(geometry.viewport.height + 0.5);
  expect(geometry.button.left, "Finish left in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.button.right, "Finish right in viewport").toBeLessThanOrEqual(geometry.viewport.width + 0.5);
  expect(geometry.still.text).toBe(stillToGo);
  expect(geometry.stillInRegion, "Still to go is the header subtitle, not repeated in the confirm region").toBe(false);
  expect(geometry.still.top, "Still to go in the viewport at scroll 0").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.still.bottom, "Still to go above Finish").toBeLessThanOrEqual(geometry.button.top + 0.5);

  // M8: scrolled to the page bottom, Finish writing remains in the viewport.
  const bottom = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const screen = document.querySelector<HTMLElement>('[data-screen="write"]')!;
    const button = [...screen.querySelectorAll<HTMLElement>("[data-confirm-bar] button")].find((el) => (el.textContent ?? "").trim() === "Finish writing")!;
    const box = button.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      maxScroll: document.documentElement.scrollHeight - innerHeight,
      vw: innerWidth,
      vh: innerHeight,
      button: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
    };
  });
  expect(Math.abs(bottom.scrollY - Math.max(0, bottom.maxScroll)), "scrolled to the page bottom").toBeLessThanOrEqual(1);
  expect(bottom.button.top, "Finish top in viewport at bottom").toBeGreaterThanOrEqual(-0.5);
  expect(bottom.button.bottom, "Finish bottom in viewport at bottom").toBeLessThanOrEqual(bottom.vh + 0.5);
  expect(bottom.button.left, "Finish left in viewport at bottom").toBeGreaterThanOrEqual(-0.5);
  expect(bottom.button.right, "Finish right in viewport at bottom").toBeLessThanOrEqual(bottom.vw + 0.5);
  await page.evaluate(() => window.scrollTo(0, 0));
}

test("compact writing layout at 390x844 keeps Finish visible at scroll 0 with 0 and 10 cards (#235)", async ({ page, device }, testInfo) => {
  await page.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(p.locator(WRITE)).toBeVisible({ timeout: 30_000 });

  // 0 cards written: Finish is in the viewport at scroll 0, in the sticky region, with Still to go in the header above.
  await expectStickyFinish(page, "Still to go: 10 red");

  // Others are on their writing screens, so the old Others writing list would have content; none renders.
  await expect(page.getByText(/^Red cards \(\d+ of \d+ written\)$/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Red cards/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Others writing" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Others writing" })).toHaveCount(0);
  await expect(page.getByText("Others writing")).toHaveCount(0);

  // Saved is the header bar's status chip and the scene's only status in WRITING; the screen holds none.
  const saved = page.locator("[data-scene-bar] [data-save]");
  await expect(saved).toHaveCount(1);
  await expect(saved).toBeVisible();
  expect(await saved.getAttribute("role")).toBe("status");
  await expect(saved).toHaveText("Saved");
  const screenStatuses = await page
    .locator('[data-screen="write"] [aria-live], [data-screen="write"] [role=\'status\'], [data-screen="write"] [role=\'alert\'], [data-screen="write"] [role=\'log\']')
    .evaluateAll((els) => els.map((el) => el.hasAttribute("data-save")));
  expect(screenStatuses).toEqual([]);

  // 10 cards written: Finish still sits in the viewport at scroll 0 after the page grows, with 0 red to go.
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(`Red card ${i}`);
  }
  await page.keyboard.press("Tab");
  await expect(page.getByText(/^Still to go: 0 red$/)).toBeVisible({ timeout: 30_000 });
  await expectStickyFinish(page, "Still to go: 0 red");
  await expect(page.getByRole("heading", { name: "Others writing" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Others writing" })).toHaveCount(0);

  try {
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      await page.evaluate(() => window.scrollTo(0, 0));
      const shot = testInfo.outputPath(`writing-layout-${scheme}-390x844.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`writing layout ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
    }
  } finally {
    await page.evaluate(() => {
      delete document.documentElement.dataset["theme"];
    });
  }
});
