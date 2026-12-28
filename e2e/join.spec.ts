import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, joinByLink, signInAsHost } from "./support/game";

// E1 (LLD 7 section 11.2): join-by-code/link state and cross-device lobby state only. Duplicate-name alert copy is owned
// by `Join.test.tsx`; exact chip copy and structure by `Lobby.test.tsx`/`rounds.test.tsx`; 390x844 lobby layout
// (LC2/#233) by `e2e/lobby-layout.spec.ts`; lobby host/seat axe by `table-a11y`.
test("a host creates a game and three players with no account join by code and by link", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the join flow is viewport-neutral; 390x844 lobby layout is owned by lobby-layout");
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
  await expect(dup.getByRole("alert")).toBeVisible();

  // Cross-device state: the host's Pitch switch reaches the seated player's static lobby chips.
  await page.getByRole("checkbox", { name: "Pitch" }).click();
  await expect(page.getByLabel("Pitch")).not.toBeChecked();
  await expect(ana.locator("[data-chips]")).toContainText("Pitch off");
});
