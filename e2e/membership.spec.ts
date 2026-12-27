import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, signInAsHost } from "./support/game";

test("remove and leave update every lobby without a reload, then the start moves everyone on", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the membership flow is viewport-neutral; 390x844 lobby layout is owned by join LC2 and #233");
  await signInAsHost(page);
  const { code } = await createGame(page, "Maya");
  const [ana, sam, lee, kit] = [await device(), await device(), await device(), await device()];
  await joinByCode(ana, code, "Ana");
  await joinByCode(sam, code, "Sam");
  await joinByCode(lee, code, "Lee");
  await joinByCode(kit, code, "Kit");
  await expectPlayers(page, ["Maya", "Ana", "Sam", "Lee", "Kit"]);

  await page.getByRole("button", { name: "Remove Sam" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sam.locator('[data-screen="departed"]')).toBeVisible();
  for (const p of [page, ana, lee, kit]) await expectPlayers(p, ["Maya", "Ana", "Lee", "Kit"]);

  await lee.getByRole("link", { name: "My seat" }).click();
  await lee.getByRole("button", { name: "Leave game" }).click();
  await lee.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await expect(lee.locator('[data-screen="departed"]')).toBeVisible();
  for (const p of [page, ana, kit]) await expectPlayers(p, ["Maya", "Ana", "Kit"]);

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, kit]) {
    await expect(p.locator('[data-screen="write"]')).toBeVisible();
    await expect(p.getByRole("heading", { name: "Write your cards" })).toBeVisible();
  }
  // The departed devices stay departed.
  for (const p of [sam, lee]) await expect(p.locator('[data-screen="departed"]')).toBeVisible();
});
