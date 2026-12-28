import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, joinByLink, LOBBY, personalLink, signInAsHost } from "./support/game";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const NAMES = ["Maya", "Ana", "Sam"];

test("reload and a second tab restore the lobby, and a personal link moves the seat", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "reload, tab and personal-link restoration are viewport-neutral");
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const [ana, sam] = [await device(), await device()];
  await joinByCode(ana, game.code, "Ana");
  await joinByLink(sam, game.invite, "Sam");

  await ana.reload();
  await expect(ana.locator(LOBBY)).toBeVisible();
  await expectPlayers(ana, NAMES);
  const tab = await ana.context().newPage();
  await tab.goto(game.invite);
  await expectPlayers(tab, NAMES);
  await tab.close();
  // The host too.
  await page.reload();
  await expect(page.getByRole("button", { name: "Start game" })).toBeEnabled();

  const link = await personalLink(ana);
  expect(link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:5002/g/${game.gameId}#k=[A-Za-z0-9_-]{22}$`));
  const second = await device();
  await second.goto(link);
  await expect(second.locator(LOBBY)).toBeVisible();
  expect(second.url()).toBe(game.invite);
  await expect(second.getByRole("list", { name: "Seats at the table" }).locator("[data-viewer]")).toContainText("Ana");

  // Pasted on Home instead of opened: the same seat, and the secret never reaches the address bar's history.
  const third = await device();
  await third.goto("/");
  await third.getByRole("button", { name: "Paste a link" }).click();
  await third.getByLabel("Personal link").fill(link);
  await third.getByRole("button", { name: "Open link" }).click();
  await expect(third.locator(LOBBY)).toBeVisible();
  expect(third.url()).toBe(game.invite);

  // Sam's device opens Ana's link: refused, it stays Sam; accepted, it becomes Ana.
  const you = sam.getByRole("list", { name: "Seats at the table" }).locator("[data-viewer]");
  const question = sam.getByRole("heading", { name: "Switch to this link?" });
  await sam.goto("/");
  await sam.goto(link);
  await expect(question).toBeVisible();
  await expect(sam.getByText("This device is signed in as Sam in this game.")).toBeVisible();
  await sam.getByRole("button", { name: "Keep this seat" }).click();
  await expect(you).toContainText("Sam");
  expect(sam.url()).toBe(game.invite);
  await sam.reload();
  await expect(you).toContainText("Sam");

  await sam.goto("/");
  await sam.goto(link);
  await sam.getByRole("button", { name: "Switch", exact: true }).click();
  await expect(you).toContainText("Ana");
  await sam.reload();
  await expect(you).toContainText("Ana");
  // Home remembers the name of the seat this device now holds, not the one it switched from.
  await sam.goto("/");
  await expect(sam.getByRole("link", { name: "Playing as Ana" })).toBeVisible();
});
