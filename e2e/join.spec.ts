import { expect, test } from "./support/fixtures";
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
