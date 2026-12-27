import type { Page } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, expectPlayers, joinByCode, joinByLink, signInAsHost } from "./support/game";

// E1 (LLD 7 section 11.2).
test("a host creates a game and three players with no account join by code and by link", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the join flow is viewport-neutral; 390x844 lobby chips and layout are owned by LC2 and #233");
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

async function expectPackChip(page: Page, expected: string, label: string): Promise<void> {
  const chip = page.locator("[data-pack-chip]");
  await expect(chip, `${label}: pack chip`).toBeVisible();
  await expect(chip, `${label}: pack chip text`).toHaveText(expected);
  expect(await chip.evaluate((el) => el.tagName), `${label}: pack chip tag`).toBe("SPAN");
  await expect(page.locator(CHIP_ROW), `${label}: no full chip row`).toHaveCount(0);
  await expect(chip.locator("button, a, input, select, textarea, [tabindex], [role], [contenteditable]"), `${label}: pack controls`).toHaveCount(0);
  const target = page.getByLabel("Score target");
  await expect(target, `${label}: one score target control`).toHaveCount(1);
  const targetRead = await target.evaluate((el) => {
    const select = el as HTMLSelectElement;
    return { value: select.value, selected: select.selectedOptions[0]?.textContent ?? "", auto: select.options[0]?.textContent ?? "" };
  });
  expect(targetRead.value, `${label}: automatic selected ${JSON.stringify(targetRead)}`).toBe("");
  expect(targetRead.selected, `${label}: resolved target shown ${JSON.stringify(targetRead)}`).toBe("Automatic (8)");
  const box = (await chip.boundingBox())!;
  expect(box.x, `${label}: pack chip left`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label}: pack chip right`).toBeLessThanOrEqual(391);
  const layout = await chip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const main = el.closest("main")!;
    const roster = document.querySelector('ul[aria-label="Players"]')!;
    const pitch = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Pitch"))!;
    return {
      className: el.className,
      width: r.width,
      mainWidth: main.getBoundingClientRect().width,
      chipTop: r.top,
      rosterBottom: roster.getBoundingClientRect().bottom,
      pitchBottom: pitch.getBoundingClientRect().bottom,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
  const at = JSON.stringify(layout);
  expect(layout.className, `${label}: pack chip self-start ${at}`).toContain("self-start");
  expect(layout.width, `${label}: pack chip pill width ${at}`).toBeLessThan(150);
  expect(layout.width, `${label}: pack chip not stretched to column ${at}`).toBeLessThan(layout.mainWidth / 2);
  expect(layout.scrollWidth, `${label}: pack chip no clip ${at}`).toBeLessThanOrEqual(layout.clientWidth + 1);
  expect(layout.chipTop, `${label}: pack chip below the roster ${at}`).toBeGreaterThanOrEqual(layout.rosterBottom - 0.5);
  expect(layout.chipTop, `${label}: pack chip beside the controls ${at}`).toBeGreaterThanOrEqual(layout.pitchBottom - 0.5);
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

  // #233 V2: the host sees each setting once as an editable control plus one static pack chip and no chip row.
  await expectPackChip(page, "Family pack", "host lobby");
  await expect(page.locator("[data-standings]")).toHaveCount(0);
  await expect(page.getByLabel("Score target")).toHaveCount(1);
  await expect(page.getByLabel("Profanity filter")).toHaveCount(1);
  await expect(page.getByLabel("Pitch")).toHaveCount(1);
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

  // A host control change reaches the host control, the host pack chip stays and the seated player's static chips update.
  await page.getByRole("checkbox", { name: "Pitch" }).click();
  await expect(page.getByLabel("Pitch")).not.toBeChecked();
  await expectPackChip(page, "Family pack", "host lobby pitch off");
  await expectChipRow(ana, ["Target 8", "Filter on", "Pitch off", "Family pack"], "seated-player lobby pitch off");
});

// #233 (LLD 7 sections 7.1a, 7.2, 9.1 and 11.2): the lobby at 390x844 for the host and a seated player: no standings band,
// the host's sticky confirm bar holds Start game inside the viewport at scroll 0, host controls appear once with one static
// pack chip, lobby seat captions read "here", no sideways scroll, light/dark screenshots and axe green.
test("#233 lobby layout at 390x844: no standings, sticky host Start, settings once, here captions, light/dark and axe", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  const [ana, sam] = [await device(), await device()];
  for (const p of [page, ana, sam]) await p.setViewportSize(PHONE);
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  for (const p of [page, ana, sam]) await expectPlayers(p, ["Maya", "Ana", "Sam"]);

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator("[data-standings]")).toHaveCount(0);
  await expect(page.locator("[data-standings-hud]")).toHaveCount(0);
  await expect(page.locator("[data-scene-header-slot]")).toHaveCount(0);
  await expect(page.locator(CHIP_ROW)).toHaveCount(0);
  await expect(page.locator("[data-pack-chip]")).toHaveText("Family pack");
  await expect(page.locator("[data-pack-chip]")).toHaveCount(1);
  await expectPackChip(page, "Family pack", "host lobby (#233)");
  await expect(page.getByLabel("Score target")).toHaveCount(1);
  await expect(page.getByLabel("Profanity filter")).toHaveCount(1);
  await expect(page.getByLabel("Pitch")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Start game" })).toHaveCount(1);
  const bar = page.locator('[data-screen="lobby"] [data-confirm-region]');
  await expect(bar).toHaveCount(1);
  await expect(bar.locator("[data-confirm-bar]")).toHaveCount(1);
  await expect(bar.locator("[data-confirm-bar]").getByRole("button", { name: "Start game" })).toBeVisible();
  const hostRead = await page.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[data-screen="lobby"] [data-confirm-region]')!;
    const bar = region.querySelector<HTMLElement>("[data-confirm-bar]")!;
    const button = [...bar.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Start game")!;
    const r = region.getBoundingClientRect();
    const b = button.getBoundingClientRect();
    const rr = bar.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      sticky: getComputedStyle(region).position,
      region: { top: r.top, bottom: r.bottom },
      bar: { top: rr.top, bottom: rr.bottom },
      button: { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height },
      vw: window.innerWidth,
      vh: window.innerHeight,
      sideways: document.documentElement.scrollWidth - window.innerWidth,
      captions: [...document.querySelectorAll("[data-seat] [data-caption]")].map((el) => el.textContent),
    };
  });
  const hostReport = JSON.stringify(hostRead);
  expect(hostRead.scrollY, `host scroll at 390x844 ${hostReport}`).toBe(0);
  expect(hostRead.sticky, `host confirm region sticky ${hostReport}`).toBe("sticky");
  expect(hostRead.region.top, `host region top ${hostReport}`).toBeGreaterThanOrEqual(0);
  expect(hostRead.region.bottom, `host region bottom ${hostReport}`).toBeLessThanOrEqual(hostRead.vh + 0.5);
  expect(hostRead.bar.top, `host bar top ${hostReport}`).toBeGreaterThanOrEqual(0);
  expect(hostRead.bar.bottom, `host bar bottom ${hostReport}`).toBeLessThanOrEqual(hostRead.vh + 0.5);
  expect(hostRead.button.top, `host Start top ${hostReport}`).toBeGreaterThanOrEqual(0);
  expect(hostRead.button.bottom, `host Start bottom ${hostReport}`).toBeLessThanOrEqual(hostRead.vh + 0.5);
  expect(hostRead.button.left, `host Start left ${hostReport}`).toBeGreaterThanOrEqual(0);
  expect(hostRead.button.right, `host Start right ${hostReport}`).toBeLessThanOrEqual(hostRead.vw + 0.5);
  expect(hostRead.button.width, `host Start width ${hostReport}`).toBeGreaterThanOrEqual(44);
  expect(hostRead.button.height, `host Start height ${hostReport}`).toBeGreaterThanOrEqual(43.5);
  expect(hostRead.sideways, `host no sideways scroll ${hostReport}`).toBeLessThanOrEqual(0);
  expect(hostRead.captions, `host here captions ${hostReport}`).toEqual(["here", "here", "here"]);

  await ana.evaluate(() => window.scrollTo(0, 0));
  await expect(ana.locator("[data-standings]")).toHaveCount(0);
  await expect(ana.locator("[data-scene-header-slot]")).toHaveCount(0);
  await expect(ana.locator("[data-confirm-region], [data-confirm-bar]")).toHaveCount(0);
  await expect(ana.getByRole("button", { name: "Start game" })).toHaveCount(0);
  await expect(ana.getByLabel("Score target")).toHaveCount(0);
  await expect(ana.getByRole("checkbox")).toHaveCount(0);
  await expectChipRow(ana, ["Target 8", "Filter on", "Pitch on", "Family pack"], "seated-player lobby");
  await expect(ana.locator('main[data-screen="lobby"]').getByText("Waiting for the host to start.")).toBeVisible();
  const seatRead = await ana.evaluate(() => ({
    scrollY: window.scrollY,
    sideways: document.documentElement.scrollWidth - window.innerWidth,
    captions: [...document.querySelectorAll("[data-seat] [data-caption]")].map((el) => el.textContent),
  }));
  const seatReport = JSON.stringify(seatRead);
  expect(seatRead.scrollY, `seat scroll ${seatReport}`).toBe(0);
  expect(seatRead.sideways, `seat no sideways scroll ${seatReport}`).toBeLessThanOrEqual(0);
  expect(seatRead.captions, `seat here captions ${seatReport}`).toEqual(["here", "here", "here"]);

  for (const [p, name] of [[page, "lobby-host"], [ana, "lobby-seat"]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await p.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      const path = testInfo.outputPath(`${name}-layout-${scheme}-390x844.png`);
      await p.screenshot({ path });
      await testInfo.attach(`${name} layout ${scheme} at 390x844`, { path, contentType: "image/png" });
      await p.evaluate(() => {
        delete document.documentElement.dataset["theme"];
      });
    }
  }
  await scan(page, "#233 lobby host 390x844");
  await scan(ana, "#233 lobby seat 390x844");
});
