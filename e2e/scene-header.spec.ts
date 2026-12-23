import type { Page } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, joinByCode, signInAsHost, writeCards } from "./support/game";
import { PHONE, reachHand } from "./support/fold";

// #228 (LLD 7 sections 7.1a, 7.2 and 9.2): every table screen carries its title and subtitle in one header bar above the
// standings band, with My seat and, for the host, Host console as icon links; nothing is repeated under the felt. Written,
// typechecked and linted with the step; they need the emulator harness, so they run at the slice gate.
test.slow();

const LANDSCAPE = { width: 844, height: 390 } as const;

type Expected = { title: string | RegExp; subtitle?: string | RegExp; host: boolean; seat?: boolean; band?: boolean };

/** The bar's content, order and geometry on one page, plus what must not repeat inside the screen. */
async function expectBar(page: Page, want: Expected, at: string): Promise<void> {
  const bar = page.locator("[data-scene-bar]");
  await expect(bar.locator("h1"), at).toHaveText(want.title);
  if (want.subtitle === undefined) await expect(bar.locator("[data-scene-subtitle]"), at).toHaveCount(0);
  else await expect(bar.locator("[data-scene-subtitle]"), at).toHaveText(want.subtitle);
  await expect(bar.getByRole("link", { name: "My seat" }), at).toHaveCount(want.seat === false ? 0 : 1);
  await expect(bar.getByRole("link", { name: "Host console" }), at).toHaveCount(want.host ? 1 : 0);
  const read = await page.evaluate(() => {
    const barBox = document.querySelector("[data-scene-bar]")!.getBoundingClientRect();
    const bandEl = document.querySelector("[data-standings]");
    const band = bandEl?.getBoundingClientRect() ?? null;
    const screen = document.querySelector("[data-screen]");
    return {
      barTop: barBox.top,
      barBottom: barBox.bottom,
      bandCount: document.querySelectorAll("[data-standings]").length,
      bandBottom: band?.bottom ?? null,
      barHeight: barBox.height,
      bandTop: band?.top ?? null,
      headerSlot: document.querySelector("[data-scene-header-slot]") !== null,
      h1: document.querySelectorAll("h1").length,
      screenH1: screen?.querySelectorAll("h1").length ?? -1,
      screenLinks: [...(screen?.querySelectorAll("a") ?? [])].filter((a) => /\/(me|host)$/.test(a.getAttribute("href") ?? "")).length,
      sideways: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  const report = `${at}: ${JSON.stringify(read)}`;
  // #233: the lobby has no standings band or header slot on any audience.
  if (want.band === false) {
    expect(read.bandCount, `no standings band in the lobby ${report}`).toBe(0);
    expect(read.headerSlot, `no empty standings header slot in the lobby ${report}`).toBe(false);
  } else {
    expect(read.bandCount, `one standings band outside the lobby ${report}`).toBe(1);
    const size = page.viewportSize()!;
    // #242: at 844x390 the band spans both columns at the top and the bar sits under it in column 1; elsewhere the bar is above.
    if (size.width > size.height && size.height <= 500) expect(read.barTop, `bar under the full-width standings band ${report}`).toBeGreaterThanOrEqual(read.bandBottom! - 0.5);
    else expect(read.barBottom, `bar above the standings band ${report}`).toBeLessThanOrEqual(read.bandTop! + 0.5);
  }
  expect(Math.abs(read.barHeight - 44), `bar is one 44 px row ${report}`).toBeLessThanOrEqual(1);
  expect(read.h1, `one h1 on the page ${report}`).toBe(1);
  expect(read.screenH1, `no h1 inside the screen ${report}`).toBe(0);
  expect(read.screenLinks, `no My seat or Host console link inside the screen ${report}`).toBe(0);
  expect(read.sideways, `no sideways scroll ${report}`).toBeLessThanOrEqual(0);
  for (const link of await bar.locator("a").all()) {
    const box = (await link.boundingBox())!;
    expect(box.width, `icon link width ${report}`).toBeGreaterThanOrEqual(43.5);
    expect(box.height, `icon link height ${report}`).toBeGreaterThanOrEqual(43.5);
  }
}

test("SH11 lobby, write and ready carry their title and subtitle in the bar, host-only Host console, at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the bar is measured on the phone project");
  const ana = await device();
  const sam = await device();
  for (const p of [page, ana, sam]) await p.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  const room = new RegExp(`^Room ${game.code} · works 72 h$`);
  await expectBar(page, { title: "Lobby", subtitle: room, host: true, band: false }, "lobby host");
  await expectBar(ana, { title: "Lobby", subtitle: room, host: false, band: false }, "lobby player");
  await expect(page.locator('[data-screen="lobby"] h1')).toHaveCount(0);

  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(p.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  await expectBar(page, { title: "Write your cards", subtitle: "Still to go: 10 red", host: true }, "write host");
  await expectBar(ana, { title: "Write your cards", subtitle: "Still to go: 10 red", host: false }, "write player");
  await expect(ana.locator('[data-screen="write"] [data-save]')).toHaveCount(0);
  await expect(ana.locator("[data-scene-bar] [data-save]")).toHaveCount(1);
  await scan(ana, "write header bar");

  await writeCards(ana);
  await expect(ana.locator('[data-screen="ready"]')).toBeVisible({ timeout: 30_000 });
  await expectBar(ana, { title: "You're ready", host: false }, "ready");
  await ana.setViewportSize(LANDSCAPE);
  await expectBar(ana, { title: "You're ready", host: false }, "ready 844x390");
});

test("SH11 hand, submitted, judge wait, judging as judge and as player keep the bar above the band at 390x844 and 844x390", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the bar is measured on the phone project");
  const { judge, players, pages } = await reachHand(page, device, 3);
  const isHost = (p: Page) => p === page;
  await expectBar(judge, { title: /^Round 1$/, subtitle: "You are judging", host: isHost(judge) }, "judgeWait");
  for (const p of players) await expectBar(p, { title: /^Round 1$/, subtitle: /^.+ is judging$/, host: isHost(p) }, "hand");
  for (const p of players) await p.setViewportSize(LANDSCAPE);
  for (const p of players) await expectBar(p, { title: /^Round 1$/, subtitle: /^.+ is judging$/, host: isHost(p) }, "hand 844x390");
  for (const p of players) await p.setViewportSize(PHONE);

  const [first] = players as [Page, Page];
  await first.locator('[data-screen="hand"] [role="radio"]').first().click();
  await first.getByRole("button", { name: /^Play "/ }).click();
  await expect(first.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  await expectBar(first, { title: /^Round 1$/, subtitle: /^.+ is judging$/, host: isHost(first) }, "submitted");
  await expect(first.locator('[data-screen="submitted"]')).not.toContainText("Waiting on");

  const second = players[1]!;
  await second.locator('[data-screen="hand"] [role="radio"]').first().click();
  await second.getByRole("button", { name: /^Play "/ }).click();
  await expect(judge.locator('[data-screen="judgeReveal"]')).toBeVisible({ timeout: 30_000 });
  for (const p of players) await expect(p.locator('[data-screen="judgingWait"]')).toBeVisible({ timeout: 30_000 });
  await expectBar(judge, { title: /^Round 1$/, subtitle: "You are judging", host: isHost(judge) }, "judgeReveal");
  for (const p of players) await expectBar(p, { title: /^Round 1$/, subtitle: /^.+ is picking$/, host: isHost(p) }, "judgingWait");
  await judge.setViewportSize(LANDSCAPE);
  await expectBar(judge, { title: /^Round 1$/, subtitle: "You are judging", host: isHost(judge) }, "judgeReveal 844x390");
  await judge.setViewportSize(PHONE);
  await scan(judge, "judgeReveal header bar");
  expect(pages).toHaveLength(3);
});

test("SH12 the 1280x720 desktop control keeps the bar above the band and the table below it", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the desktop control");
  const { players } = await reachHand(page, device, 3, { width: 1280, height: 720 });
  const p = players[0]!;
  await expectBar(p, { title: /^Round 1$/, subtitle: /^.+ is judging$/, host: p === page }, "desktop hand");
  const read = await p.evaluate(() => ({
    bar: document.querySelector("[data-scene-bar]")!.getBoundingClientRect().height,
    felt: document.querySelector("[data-felt]")!.getBoundingClientRect().top,
    bandBottom: document.querySelector("[data-standings]")!.getBoundingClientRect().bottom,
  }));
  expect(read.felt, `table below the band ${JSON.stringify(read)}`).toBeGreaterThanOrEqual(read.bandBottom - 0.5);
});

test("SH11 the Board of a seatless host shows Spectating with Host console and no My seat", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the bar is measured on the phone project");
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const p of [page, ana, sam, lee]) await p.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.locator('[data-screen="lobby"]')).toBeVisible();
  await expectBar(page, { title: "Lobby", subtitle: new RegExp(`^Room ${game.code}`), host: true, seat: false, band: false }, "lobby, seatless host");
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator('[data-screen="board"]')).toBeVisible({ timeout: 30_000 });
  await expectBar(page, { title: "Spectating", host: true, seat: false }, "board");
  await scan(page, "board header bar");
});
