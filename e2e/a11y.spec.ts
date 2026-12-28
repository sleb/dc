import type { Page } from "@playwright/test";
import { bothProjects, expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import {
  createGame, expectPlayers, holdResult, joinByCode, joinByLink, openHostConsole, personalLink, signInAsHost,
} from "./support/game";

// X1 (LLD 7 sections 9.2 and 11.3): axe on every reachable non-table screen in the section 7.2 inventory, in both
// schemes, at the pinned reference viewports: Pixel 390x844 and desktop 1280x720 (every page, including `device()` pages).
// Table scenes and layers are owned by `e2e/table-a11y.spec.ts`. The two unreachable screens ("Update required" and
// "Update needed") are named in the plan.
test.slow();

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 720 };

const screen = (page: Page, name: string) => page.locator(`[data-screen="${name}"]`);
const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);
type Box = { x: number; y: number; width: number; height: number };
const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function writeAll(page: Page): Promise<void> {
  await expect(screen(page, "write")).toBeVisible();
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(`Red card ${i}`);
  }
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

async function pollScreen(pages: Page[], name: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await visible(p, `[data-screen="${name}"]`)) return (found = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  return found!;
}

test("every reachable non-table screen passes axe in both schemes", async ({ page, device }, testInfo) => {
  bothProjects(testInfo, "the non-table axe screen walk and result-toast geometry cover the pinned 390x844 phone and 1280x720 desktop reference viewports (LLD 7 section 11.3)");
  const viewport = testInfo.project.name === "pixel" ? PHONE : DESKTOP;
  await page.setViewportSize(viewport);
  const pinDevice = async (): Promise<Page> => {
    const p = await device();
    await p.setViewportSize(viewport);
    return p;
  };
  await page.goto("/");
  await scan(page, "home");
  await page.goto("/games");
  await scan(page, "past-games");
  await page.goto("/nope");
  await scan(page, "not-found");
  await page.goto("/host/finish");
  await scan(page, "host-finish");
  await page.goto("/host");
  await scan(page, "host-home (signed out)");

  await signInAsHost(page);
  await scan(page, "host-home");
  const game = await createGame(page, "Maya", { target: 2 });

  const [ana, sam, lee] = [await pinDevice(), await pinDevice(), await pinDevice()];
  await ana.goto(game.invite);
  await scan(ana, "invite");
  await joinByLink(ana, game.invite, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await joinByCode(lee, game.code, "Lee");
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);

  // Sam opens Ana's personal link while seated: the switch question is a real screen, not a redirect.
  await ana.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://127.0.0.1:5002" });
  const anaLink = await personalLink(ana);
  await sam.goto(anaLink);
  await expect(screen(sam, "switch")).toBeVisible({ timeout: 30_000 });
  await scan(sam, "switch");
  await sam.getByRole("button", { name: "Keep this seat" }).click();
  await expect(screen(sam, "lobby")).toBeVisible();

  await ana.getByRole("link", { name: "My seat" }).click();
  // Me is a lazy route with its own loading gate: wait for the real screen content, not its Suspense fallback or skeleton.
  await expect(screen(ana, "me")).toBeVisible({ timeout: 30_000 });
  await expect(ana.getByRole("button", { name: "Copy personal link" })).toBeVisible({ timeout: 30_000 });
  await scan(ana, "me");
  await ana.getByRole("button", { name: "Dark" }).click();
  await scan(ana, "me (dark chosen)");
  await ana.getByRole("link", { name: "Back to the game" }).click();
  await expect(screen(ana, "lobby")).toBeVisible();

  // The host leaves the seat, then starts with the three joiners: the host lands on the read-only Board.
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await expect(screen(page, "lobby")).toBeVisible();
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(screen(page, "board")).toBeVisible({ timeout: 30_000 });

  const players = [ana, sam, lee];
  await writeAll(ana);
  await expect(screen(ana, "ready")).toBeVisible({ timeout: 30_000 });
  for (const p of [sam, lee]) await writeAll(p);
  await pollScreen(players, "hand");
  const judge = await pollScreen(players, "judgeWait");

  // One non-judge plays before the round's other submission is in; the last submission then closes the round
  // automatically (`allIn`), which is why the judge never presses reveal here.
  const [first, second] = players.filter((p) => p !== judge);
  await expect(screen(first!, "hand")).toBeVisible({ timeout: 30_000 });
  await screen(first!, "hand").locator('[role="radio"]').first().click();
  await first!.getByRole("button", { name: /^Play "/ }).click();
  await expect(screen(first!, "submitted")).toBeVisible();
  await screen(second!, "hand").locator('[role="radio"]').first().click();
  await second!.getByRole("button", { name: /^Play "/ }).click();
  const reveal = await pollScreen(players, "judgeReveal");
  await pollScreen(players, "judgingWait");

  await openHostConsole(page);
  await scan(page, "host-console");

  await reveal.locator('[role="radio"]').first().click();
  await reveal.getByRole("button", { name: /^Pick "/ }).click();
  // The geometry needs the next-round screen that has a confirm bar (a hand), so the bar is measured rather than skipped
  // (#115 review 4821445446); all pages are pinned to the reference viewport (390x844 Pixel, 1280x720 desktop).
  let resultPage: Page | undefined;
  await expect.poll(async () => {
    for (const p of players) {
      if ((await visible(p, "[data-result]")) && (await visible(p, "[data-confirm-bar]"))) return (resultPage = p), true;
    }
    return false;
  }, { timeout: 30_000 }).toBe(true);
  // Focus inside pauses the 3 s auto-dismiss (#191) while the geometry rounds run.
  await holdResult(resultPage!);

  // V2 (LLD 7 sections 7.1 and 11.3): the result is a fixed bottom toast at both pinned reference widths, in both themes. It must
  // not move the screen it covers, nor cover the confirm bar or the green line. Dismissing must leave the screen's box
  // exactly as it was, which is what "no layout shift" means for a fixed overlay. Each scheme is set in the loop below to
  // measure both.
  const result = resultPage!.locator("[data-result]");
  const screenBox = resultPage!.locator("[data-screen]");
  const dismiss = result.getByRole("button", { name: "Dismiss" });
  const bar = resultPage!.locator("[data-confirm-bar]").first();
  let screenTop: Box | null = null;
  try {
    for (const scheme of ["light", "dark"] as const) {
      await resultPage!.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      // The screen box is read at scroll 0: the dismiss check below compares it with the box after the toast is gone.
      await resultPage!.evaluate(() => window.scrollTo(0, 0));
      const green = resultPage!.locator("[data-screen] [data-green-line]").first();
      const before = await screenBox.boundingBox();
      expect(before, `screen box (${scheme})`).not.toBeNull();
      // Owner's decision (#179), replacing the stricter "the toast never covers the green copy at scroll 0": on a 390x844 phone
      // the screen's green line (#205, one 24 px line) sits at 520 to 544 under the 360 px table, and the toast (fixed, 494 to
      // 708) must sit above the sticky confirm region (dock plus Play, 136 px, #237), so at scroll 0 it covers the line and no position above the region can avoid
      // that. The invariant is that the line can always be scrolled clear of the toast: at the top of the viewport (0 to 24) it
      // ends well above the toast's top. `MEASURED_390x844` in `slots.ts` pins that arithmetic.
      await expect(green, `the result screen has one green line (${scheme})`).toHaveCount(1);
      await green.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await expect(green, `the result screen shows its green line (${scheme})`).toBeInViewport();
      const toastBox = await result.boundingBox();
      expect(toastBox, `toast (${scheme})`).not.toBeNull();
      // #237: the toast rides above the whole sticky confirm region (dock plus Play), not only the Play bar: its bottom edge
      // clears the region's top at this scroll (the 136 px region keeps the toast above it at the 390x844 reference viewport).
      const regionBox = await resultPage!.locator("[data-confirm-region]").first().boundingBox();
      expect(regionBox, `the confirm region (${scheme})`).not.toBeNull();
      expect(toastBox!.y + toastBox!.height, `the toast clears the confirm region's top (${scheme}) toast ${JSON.stringify(toastBox)} region ${JSON.stringify(regionBox)}`).toBeLessThanOrEqual(regionBox!.y + 0.5);
      expect((await dismiss.boundingBox())!.height, `Dismiss (${scheme})`).toBeGreaterThanOrEqual(44);
      const greenBox = await green.boundingBox();
      expect(greenBox, `the green line box (${scheme})`).not.toBeNull();
      expect(intersects(toastBox!, greenBox!), `the toast covers the green line scrolled to the top (${scheme})`).toBe(false);
      // The bar is sticky: scroll to the bottom so it sits on the viewport edge. That is where an assumed rather than a
      // measured inset let the toast cover the action (the defect this check caught).
      await resultPage!.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(bar, `the confirm bar (${scheme})`).toBeInViewport();
      // The toast follows the bar's real top on scroll (#216 review), so both boxes are read at this scroll, once the scroll's
      // re-measure has landed.
      await expect.poll(async () => {
        const [t, b] = await Promise.all([result.boundingBox(), bar.boundingBox()]);
        return t !== null && b !== null && !intersects(t, b) ? "clear" : `toast ${JSON.stringify(t)} bar ${JSON.stringify(b)}`;
      }, { message: `the toast covers the confirm bar (${scheme})` }).toBe("clear");
      if (scheme === "dark") {
        screenTop = before;
        await resultPage!.evaluate(() => window.scrollTo(0, 0));
        // Opening the disclosure must not push the action below the panel's fold (#115 review 4821445433).
        await resultPage!.locator("[data-result] summary").click();
        await expect(dismiss).toBeInViewport();
        await dismiss.click();
        await expect(result).toHaveCount(0);
        // #216 review: the toast's room goes on Dismiss when the viewport ends inside the page without it, so the screen may
        // get shorter below the viewport, but nothing in view moves: its top and width, and the bar, stay put.
        const after = await screenBox.boundingBox();
        expect({ ...after!, height: 0 }).toEqual({ ...screenTop!, height: 0 });
        expect(after!.y + after!.height, "the screen still reaches the viewport's bottom edge").toBeGreaterThanOrEqual(Math.min(screenTop!.y + screenTop!.height, resultPage!.viewportSize()!.height) - 0.5);
      }
    }
  } finally {
    // A failure inside the loop must not leave the rest of the walk dark.
    await resultPage!.evaluate(() => {
      delete document.documentElement.dataset["theme"];
    });
  }

  // One player leaves mid-game: the other two are paused until a third joins.
  const leaver = players[2]!;
  const rest = players.filter((p) => p !== leaver);
  await leaver.getByRole("link", { name: "My seat" }).click();
  await leaver.getByRole("button", { name: "Leave game" }).click();
  await leaver.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await scan(leaver, "departed");
  const paused = await pollScreen(rest, "paused");
  await expect(paused.locator("[data-layer='pause']")).toHaveAttribute("data-active", "true", { timeout: 30_000 });

  // A mid-game join is seated but not in the open round's roster: the sit-out screen.
  const rin = await pinDevice();
  await rin.goto("/");
  await rin.getByLabel("Room code").fill(game.code);
  await rin.getByLabel("Your name").fill("Rin");
  await rin.getByRole("button", { name: "Join game" }).click();
  const saveSheet = rin.getByRole("dialog", { name: "Save your personal link" });
  await saveSheet.getByRole("button", { name: "Continue" }).click({ timeout: 15_000 }).catch(() => {});
  // A mid-game joiner writes for the next round; once ready, the recovery activates them outside the open roster.
  await writeAll(rin);
  const sitting = await pollScreen([rin], "sitOut");
  await expect(sitting.locator("[data-table-scene]")).toBeVisible();

  // Reissue one seat: a reload makes the old device find its seat gone and land on NeedsLink.
  await page.getByRole("button", { name: "Reissue link for Ana" }).click();
  await page.getByRole("dialog", { name: "Reissue link for Ana" }).getByRole("button", { name: "Reissue link" }).click();
  const newLink = page.getByRole("dialog", { name: "New link for Ana" });
  await expect(newLink).toBeVisible();
  await ana.reload();
  const revoked = await pollScreen([ana], "needs-link");
  await scan(revoked, "needs-link");
  await newLink.getByRole("button", { name: "Open the lobby" }).click();

  // End and delete: Over, then Gone on the remaining seat. #192: the result presentation is in the table scene's result
  // scene (header strip only, ranked Final standings list, no inline result panel); its axe is owned by table-a11y.
  await page.getByRole("button", { name: "End game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "End game" }).click();
  const over = await pollScreen([sam], "over");
  await expect(over.locator('[data-result-scene][data-phase="ended"]')).toBeVisible();
  await expect(over.locator("[data-result]")).toHaveCount(0);
  await expect(over.locator("[data-standings] [data-scores]")).toHaveCount(0);
  await expect(over.getByRole("list", { name: "Final standings" })).toBeVisible();
  // History is reached from Over (LLD 7 section 7.2); the host console has no link to it.
  await over.getByRole("link", { name: "History" }).click();
  await scan(over, "history");
  await sam.goto(`/g/${game.gameId}`);

  // The finished game reaches Host home, Past games and Home with the switch, before the host deletes it.
  await page.goto("/host");
  await expect(screen(page, "host-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Past games" })).toHaveAttribute("href", "/games");
  await scan(page, "host-home (signed in, finished)");
  await page.goto("/games");
  await expect(screen(page, "past-games")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('main[data-screen="past-games"] a[href^="/g/"]')).toHaveCount(1);
  await scan(page, "past-games (finished)");
  await page.goto("/");
  await expect(screen(page, "home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("navigation", { name: "Games" })).toBeVisible();
  await scan(page, "home (finished known)");

  await page.goto(`/g/${game.gameId}/host`);
  await expect(page.locator('[data-screen="host-console"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Delete game..." }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this game?" });
  await dialog.getByLabel("Room code").fill(game.code);
  await dialog.getByRole("button", { name: "Delete game" }).click();
  const gone = await pollScreen([sam], "gone");
  await scan(gone, "gone");
});
