import type { Page } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

// #234 (LLD 7 sections 7.2, 9.1 and 11.2): the writing primer is a bordered panel with a heading, an ordered list of three
// steps, three green-to-red chip pairs with visible GREEN/RED labels and shapes, and the examples-only note. At 390x844
// in light and dark the panel and chips fit the viewport with no element or page sideways scroll, and axe is clean.
// The spec sets its own 390x844 viewport on the Pixel project, matching update-banner.
test.slow();
test.beforeEach(({}, testInfo) => onlyInProject(testInfo, "pixel", "the primer spec sets its own 390x844 viewport"));

const PHONE = { width: 390, height: 844 };
const PRIMER = '[data-part="writing-primer"]';
const SAMPLES = "Examples of a green adjective and a red noun that could fit it";
const PAIRS = [
  ["Sticky", "A melted popsicle"],
  ["Overrated", "The Mona Lisa"],
  ["Dangerous", "A slip 'n slide"],
] as const;

async function expectChips(page: Page): Promise<void> {
  const primer = page.locator(PRIMER);
  await expect(primer).toBeVisible({ timeout: 30_000 });
  await expect(primer.getByRole("heading", { level: 2 })).toHaveText("How a round works");
  const steps = primer.locator("ol > li");
  await expect(steps).toHaveCount(3);
  expect(await steps.allTextContents()).toEqual([
    "The judge flips a green adjective.",
    "Everyone else plays the red noun that fits best.",
    "The judge picks a winner.",
  ]);
  const rows = primer.getByRole("list", { name: SAMPLES }).locator(":scope > li");
  await expect(rows).toHaveCount(3);
  for (let i = 0; i < PAIRS.length; i++) {
    const row = rows.nth(i);
    const green = row.locator('[data-kind="green"]');
    const red = row.locator('[data-kind="red"]');
    await expect(green).toBeVisible();
    await expect(red).toBeVisible();
    await expect(green).toHaveText(`GREEN ${PAIRS[i]![0]}`);
    await expect(red).toHaveText(`RED ${PAIRS[i]![1]}`);
    const arrow = row.locator('[aria-hidden="true"]');
    await expect(arrow).toHaveCount(1);
    await expect(arrow).toHaveText("→");
    await expect(arrow).toBeVisible();
  }
  await expect(primer).toContainText("Examples only. Your round's green cards come from the game.");
}

test("the writing primer panel and chips fit 390x844 in light and dark with no sideways scroll and pass axe (#234)", async ({ page, device }, testInfo) => {
  await page.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator('[data-screen="write"]')).toBeVisible();
  await expectChips(page);

  try {
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      await page.locator(PRIMER).evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      const geometry = await page.evaluate((selector) => {
        const primer = document.querySelector(selector)!;
        const panel = primer.getBoundingClientRect();
        const rows = [...primer.querySelectorAll("ul > li")].map((row) => {
          const box = row.getBoundingClientRect();
          return { scrollWidth: row.scrollWidth, clientWidth: row.clientWidth, x: box.x, right: box.right };
        });
        const chips = [...primer.querySelectorAll<HTMLElement>("[data-kind]")].map((chip) => {
          const box = chip.getBoundingClientRect();
          return {
            kind: chip.getAttribute("data-kind"),
            x: box.x,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            width: box.width,
            height: box.height,
            scrollWidth: chip.scrollWidth,
            clientWidth: chip.clientWidth,
          };
        });
        const overflows = [...primer.querySelectorAll<HTMLElement>("*")]
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          .map((el) => ({ tag: el.tagName, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
        return {
          view: { width: innerWidth, height: innerHeight },
          pageScrollWidth: document.documentElement.scrollWidth,
          panel: { x: panel.x, right: panel.right, top: panel.top, bottom: panel.bottom, width: panel.width, height: panel.height },
          primerScroll: { scrollWidth: primer.scrollWidth, clientWidth: primer.clientWidth },
          rows,
          chips,
          overflows,
        };
      }, PRIMER);
      expect(geometry.pageScrollWidth, `${scheme}: page sideways scroll`).toBeLessThanOrEqual(geometry.view.width);
      expect(geometry.primerScroll.scrollWidth, `${scheme}: primer scroll`).toBeLessThanOrEqual(geometry.primerScroll.clientWidth + 1);
      expect(geometry.overflows, `${scheme}: element sideways scroll inside the primer`).toEqual([]);
      expect(geometry.panel.width, `${scheme}: panel width`).toBeGreaterThan(0);
      expect(geometry.panel.height, `${scheme}: panel height`).toBeGreaterThan(0);
      expect(geometry.panel.x, `${scheme}: panel left`).toBeGreaterThanOrEqual(-0.5);
      expect(geometry.panel.right, `${scheme}: panel right`).toBeLessThanOrEqual(geometry.view.width + 0.5);
      expect(geometry.panel.top, `${scheme}: panel top in viewport`).toBeGreaterThanOrEqual(-0.5);
      expect(geometry.panel.bottom, `${scheme}: panel bottom in viewport`).toBeLessThanOrEqual(geometry.view.height + 0.5);
      expect(geometry.rows).toHaveLength(3);
      for (const row of geometry.rows) expect(row.scrollWidth, `${scheme}: pair row scroll`).toBeLessThanOrEqual(row.clientWidth + 1);
      expect(geometry.chips).toHaveLength(6);
      for (const chip of geometry.chips) {
        expect(chip.width, `${scheme}: ${chip.kind} chip width`).toBeGreaterThan(0);
        expect(chip.height, `${scheme}: ${chip.kind} chip height`).toBeGreaterThan(0);
        expect(chip.x, `${scheme}: ${chip.kind} chip left`).toBeGreaterThanOrEqual(geometry.panel.x - 0.5);
        expect(chip.right, `${scheme}: ${chip.kind} chip right`).toBeLessThanOrEqual(geometry.panel.right + 0.5);
        expect(chip.top, `${scheme}: ${chip.kind} chip top in viewport`).toBeGreaterThanOrEqual(-0.5);
        expect(chip.bottom, `${scheme}: ${chip.kind} chip bottom in viewport`).toBeLessThanOrEqual(geometry.view.height + 0.5);
        expect(chip.scrollWidth, `${scheme}: ${chip.kind} chip scroll`).toBeLessThanOrEqual(chip.clientWidth + 1);
      }
      const shot = testInfo.outputPath(`writing-primer-${scheme}-390x844.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`writing primer ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
    }
  } finally {
    await page.evaluate(() => {
      delete document.documentElement.dataset["theme"];
    });
  }
  await scan(page, "writing primer at 390x844");
});
