import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, joinByCode, personalLink, signInAsHost } from "./support/game";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const WRITE = '[data-screen="write"]';

test("E2 two devices on one seat converge on a draft, and a reload restores it", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "draft convergence is viewport-neutral; the 390x844 writing layout is owned by writing-layout and writing-primer");
  await signInAsHost(page);
  const { code } = await createGame(page, "Maya");
  const [ana, sam, lee] = [await device(), await device(), await device()];
  await joinByCode(ana, code, "Ana");
  await joinByCode(sam, code, "Sam");
  await joinByCode(lee, code, "Lee");

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam, lee]) {
    await expect(p.locator(WRITE)).toBeVisible();
    await expect(p.getByRole("heading", { name: "Write your cards" })).toBeVisible();
  }

  // Ana writes two red cards; the header pill is the server's `you.cardsLeft`, so it turns 10 into 8 only after an accepted save.
  await ana.getByRole("textbox", { name: "Red card 1", exact: true }).fill("My first car");
  await ana.getByRole("button", { name: "Add a card" }).click();
  await ana.getByRole("textbox", { name: "Red card 2", exact: true }).fill("The DMV");
  await expect(ana.getByText(/^Still to go: 8 red$/)).toBeVisible();

  // A second device opens Ana's personal link: the same seat, and the server draft paints there.
  const link = await personalLink(ana, WRITE);
  const second = await device();
  await second.goto(link);
  await expect(second.locator(WRITE)).toBeVisible();
  await expect(second.getByRole("textbox", { name: "Red card 1", exact: true })).toHaveValue("My first car");
  await expect(second.getByRole("textbox", { name: "Red card 2", exact: true })).toHaveValue("The DMV");

  // An edit on the second device reaches the first without a reload.
  await second.getByRole("button", { name: "Add a card" }).click();
  await second.getByRole("textbox", { name: "Red card 3", exact: true }).fill("Tax Day");
  await expect(ana.getByRole("textbox", { name: "Red card 3", exact: true })).toHaveValue("Tax Day");
  await expect(ana.getByText(/^Still to go: 7 red$/)).toBeVisible();

  // A reload of the first restores the converged draft.
  await ana.reload();
  await expect(ana.locator(WRITE)).toBeVisible();
  await expect(ana.getByRole("textbox", { name: "Red card 1", exact: true })).toHaveValue("My first car");
  await expect(ana.getByRole("textbox", { name: "Red card 2", exact: true })).toHaveValue("The DMV");
  await expect(ana.getByRole("textbox", { name: "Red card 3", exact: true })).toHaveValue("Tax Day");
});
