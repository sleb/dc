import { expect, onlyInProject, test } from "./support/fixtures";
import { expectPlayers } from "./support/game";
import { seedTable } from "./support/seed";

test("remove and leave update every lobby without a reload, then the start moves everyone on", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the membership flow is viewport-neutral; 390x844 lobby layout is owned by lobby-layout");
  const table = await seedTable(page, device, { names: ["Maya", "Ana", "Sam", "Lee", "Kit"] });
  const ana = table.pageOf("Ana");
  const sam = table.pageOf("Sam");
  const lee = table.pageOf("Lee");
  const kit = table.pageOf("Kit");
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
