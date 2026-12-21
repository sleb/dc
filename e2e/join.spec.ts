import type { Page } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, joinByLink, signInAsHost } from "./support/game";

// E1 (LLD 7 section 11.2).
test("a host creates a game and three players with no account join by code and by link", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya");

  const [ana, sam, lee, dup] = [await device(), await device(), await device(), await device()];
  await joinByCode(ana, game.code, "Ana");
  await joinByLink(sam, game.invite, "Sam");
  await joinByLink(lee, game.invite, "Lee");
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);

  await dup.goto(game.invite);
  await dup.getByLabel("Your name").fill("ana");
  await dup.getByRole("button", { name: "Join as ana" }).click();
  await expect(dup.getByRole("alert")).toHaveText("Someone here already has that name. Try another.");
});

// LC2 (#209; LLD 7 sections 7.2, 7.4, 9.1 and 11.3): the shared read-only chip row at 390x844, host-only roster,
// seats-first players contract, no sideways scroll, and axe in light and dark.
const PHONE = { width: 390, height: 844 };
const CHIP_ROW = "[data-chips]";
async function expectChipRow(page: Page, expected: string[], label: string): Promise<void> {
  const row = page.locator(CHIP_ROW);
  await expect(row, `${label}: chip row`).toBeVisible();
  await expect(row.locator("span"), `${label}: chip text`).toHaveText(expected);
  await expect(row.locator("button, a, input, select, textarea, [tabindex], [role], [contenteditable]"), `${label}: chip controls`).toHaveCount(0);
  for (const chip of await row.locator("span").all()) await expect(chip, `${label}: chip visible`).toBeVisible();
  const boxes = await row.locator("span").evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { tag: el.tagName, x: box.x, right: box.right, width: box.width, height: box.height };
    }),
  );
  for (const box of boxes) {
    expect(box.tag, `${label}: chip tag`).toBe("SPAN");
    expect(box.x, `${label}: chip left`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${label}: chip right`).toBeLessThanOrEqual(391);
    expect(box.width, `${label}: chip width`).toBeGreaterThan(0);
    expect(box.height, `${label}: chip height`).toBeGreaterThan(0);
  }
  const inside = await row.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(inside.scrollWidth, `${label}: chip row overflow`).toBeLessThanOrEqual(inside.clientWidth + 1);
  const pageWidth = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: innerWidth }));
  expect(pageWidth.scroll, `${label}: sideways scroll`).toBeLessThanOrEqual(pageWidth.view);
}

test("LC2 lobby settings chips, host-only roster, 390 no sideways scroll and axe in light and dark (#209)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await p.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);

  await expectChipRow(page, ["Target 8", "Filter on", "Pitch on", "Family pack"], "host lobby");
  const roster = page.getByRole("list", { name: "Players" });
  await expect(roster).toHaveCount(1);
  await expect(roster.getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Remove Ana" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Sam" })).toBeVisible();
  await expect(page.getByLabel("Score target")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Profanity filter" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start game" })).toBeVisible();

  await expectChipRow(ana, ["Target 8", "Filter on", "Pitch on", "Family pack"], "seated-player lobby");
  await expect(ana.getByRole("list", { name: "Players" })).toHaveCount(0);
  await expect(ana.getByRole("list", { name: "Seats at the table" })).toHaveCount(1);

  for (const [p, name] of [[page, "lobby-host"], [ana, "lobby-seat"]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await p.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      const path = testInfo.outputPath(`${name}-chips-${scheme}-390x844.png`);
      await p.screenshot({ path });
      await testInfo.attach(`${name} chips ${scheme} at 390x844`, { path, contentType: "image/png" });
      await p.evaluate(() => {
        delete document.documentElement.dataset["theme"];
      });
    }
  }
  await scan(page, "lobby (host, chips) at 390x844");
  await scan(ana, "lobby (seat, chips) at 390x844");

  // A host control change reaches the static chips on both the host and a seated player, with no control inside the row.
  await page.getByRole("checkbox", { name: "Pitch" }).click();
  await expectChipRow(page, ["Target 8", "Filter on", "Pitch off", "Family pack"], "host lobby pitch off");
  await expectChipRow(ana, ["Target 8", "Filter on", "Pitch off", "Family pack"], "seated-player lobby pitch off");
});
