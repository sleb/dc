import type { Page } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

// #235 (LLD 7 sections 6.3, 7.2, 7.3, 10.1 and 11.2): the compact writing screen keeps Finish writing in the viewport at
// scroll 0 with 0 and 10 cards written, in a sticky confirm region whose inner bar carries "Still to go: N red" under the
// button. Saved is the header status chip, the red-count heading and Others writing list are gone, and axe passes in light
// and dark at 390x844 with viewport screenshots attached for the eye check (no pixel diff).
test.slow();
test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "pixel", "the writing layout spec sets its own 390x844 viewport"));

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
  const still = page.getByText(new RegExp(`^${stillToGo}$`));
  await expect(still).toHaveCount(1);
  const geometry = await page.evaluate(() => {
    const screen = document.querySelector<HTMLElement>('[data-screen="write"]')!;
    const region = screen.querySelector<HTMLElement>("[data-confirm-region]")!;
    const bar = region.querySelector<HTMLElement>("[data-confirm-bar]")!;
    const button = [...bar.querySelectorAll("button")].find((el) => (el.textContent ?? "").trim() === "Finish writing")!;
    const still = [...bar.querySelectorAll<HTMLElement>("p, span")].find((el) => /^Still to go: \d+ red$/.test((el.textContent ?? "").trim()))!;
    const rb = region.getBoundingClientRect();
    const bb = button.getBoundingClientRect();
    const sb = still.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      viewport: { width: innerWidth, height: innerHeight },
      position: getComputedStyle(region).position,
      bottom: getComputedStyle(region).bottom,
      region: { top: rb.top, bottom: rb.bottom, left: rb.left, right: rb.right },
      button: { top: bb.top, bottom: bb.bottom, left: bb.left, right: bb.right },
      still: { top: sb.top, bottom: sb.bottom, text: (still.textContent ?? "").trim() },
      stillAfterButton: Boolean(button.compareDocumentPosition(still) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  expect(geometry.scrollY, "starts at scroll 0").toBe(0);
  expect(geometry.position, "confirm region is sticky").toBe("sticky");
  expect(geometry.bottom, "confirm region is pinned to the bottom edge").toBe("0px");
  expect(geometry.region.top, "region top in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.region.bottom, "region bottom in viewport").toBeLessThanOrEqual(geometry.viewport.height + 0.5);
  expect(geometry.region.left, "region left in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.region.right, "region right in viewport").toBeLessThanOrEqual(geometry.viewport.width + 0.5);
  expect(geometry.button.top, "Finish top in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.button.bottom, "Finish bottom in viewport").toBeLessThanOrEqual(geometry.viewport.height + 0.5);
  expect(geometry.button.left, "Finish left in viewport").toBeGreaterThanOrEqual(-0.5);
  expect(geometry.button.right, "Finish right in viewport").toBeLessThanOrEqual(geometry.viewport.width + 0.5);
  expect(geometry.still.text).toBe(stillToGo);
  expect(geometry.stillAfterButton, "Still to go follows Finish").toBe(true);
  expect(geometry.still.top, "Still to go under the button").toBeGreaterThanOrEqual(geometry.button.bottom - 0.5);
  expect(geometry.still.bottom, "Still to go in viewport").toBeLessThanOrEqual(geometry.viewport.height + 0.5);
}

test("compact writing layout at 390x844 keeps Finish visible at scroll 0 with 0 and 10 cards and passes axe (#235)", async ({ page, device }, testInfo) => {
  await page.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(p.locator(WRITE)).toBeVisible({ timeout: 30_000 });

  // 0 cards written: Finish is in the viewport at scroll 0, in the sticky region, with Still to go under it.
  await expectStickyFinish(page, "Still to go: 10 red");

  // Others are on their writing screens, so the old Others writing list would have content; none renders.
  await expect(page.getByText(/^Red cards \(\d+ of \d+ written\)$/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Red cards/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Others writing" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Others writing" })).toHaveCount(0);
  await expect(page.getByText("Others writing")).toHaveCount(0);

  // Saved is the header status chip and the scene's only status in WRITING.
  const saved = page.locator(`${WRITE} header [data-save]`);
  await expect(saved).toHaveCount(1);
  await expect(saved).toBeVisible();
  expect(await saved.getAttribute("role")).toBe("status");
  await expect(saved).toHaveText("Saved");
  const screenStatuses = await page
    .locator('[data-screen="write"] [aria-live], [data-screen="write"] [role=\'status\'], [data-screen="write"] [role=\'alert\'], [data-screen="write"] [role=\'log\']')
    .evaluateAll((els) => els.map((el) => el.hasAttribute("data-save")));
  expect(screenStatuses).toEqual([true]);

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
  await scan(page, "compact writing layout at 390x844");
});
