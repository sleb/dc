import type { Page, TestInfo } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, openHostConsole, signInAsHost } from "./support/game";

// #259/#277 (LLD 7 sections 2.2, 7.2, 9.1, 11.2 and 11.3): Home, Past games and Host home at 390x844: the shared Games
// switch, 44 px targets, keyboard order and visible focus, no sideways scroll and 390x844 light/dark screenshots for the
// eye check (no pixel diff). The M6 pixel styling (ink borders, hard shadows, mono uppercase, gold current tab) is owned
// by `startScreens.guard.test.ts` and `tokens.test.ts`, and the exact focus-ring rule by `styles/focus.test.ts`; axe on the
// Home, Past games and Host home states (fresh, signed out/in, finished) is owned by the both-project `a11y` non-table walk.
const PHONE = { width: 390, height: 844 };

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const read = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: innerWidth }));
  expect(read.scroll, `${label}: sideways scroll ${JSON.stringify(read)}`).toBeLessThanOrEqual(read.view);
}

async function expectTouchTargets(page: Page, label: string): Promise<void> {
  const read = await page.evaluate(() => {
    const main = document.querySelector("main[data-screen]")!;
    return [...main.querySelectorAll<HTMLElement>("a, button, input, select, summary")].map((el) => {
      const target = el.matches('input[type="checkbox"], input[type="radio"]') ? (el.closest("label") ?? el) : el;
      const r = target.getBoundingClientRect();
      const s = getComputedStyle(target);
      return {
        tag: target.tagName,
        type: (el as HTMLInputElement).type ?? "",
        text: (target.textContent ?? "").trim().slice(0, 40),
        width: r.width,
        height: r.height,
        visible: r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none",
      };
    });
  });
  const visible = read.filter((r) => r.visible);
  expect(visible.length, `${label}: has controls`).toBeGreaterThan(0);
  for (const r of visible) {
    expect(r.width, `${label}: ${r.tag} ${r.type} "${r.text}" width ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(43.5);
    expect(r.height, `${label}: ${r.tag} ${r.type} "${r.text}" height ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(43.5);
  }
}

async function expectSwitch(page: Page, current: "live" | "past", label: string): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Games" });
  await expect(nav, `${label}: Games switch`).toBeVisible();
  const live = nav.getByRole("link", { name: "Live" });
  const past = nav.getByRole("link", { name: "Past games" });
  await expect(live, `${label}: Live href`).toHaveAttribute("href", "/");
  await expect(past, `${label}: Past games href`).toHaveAttribute("href", "/games");
  if (current === "live") {
    await expect(live, `${label}: Live current`).toHaveAttribute("aria-current", "page");
    await expect(past, `${label}: Past games not current`).not.toHaveAttribute("aria-current", "page");
  } else {
    await expect(past, `${label}: Past games current`).toHaveAttribute("aria-current", "page");
    await expect(live, `${label}: Live not current`).not.toHaveAttribute("aria-current", "page");
  }
  const links = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Games"]')!;
    return [...nav.querySelectorAll("a")].map((a) => {
      const r = a.getBoundingClientRect();
      return { text: a.textContent ?? "", current: a.getAttribute("aria-current"), width: r.width, height: r.height };
    });
  });
  const active = links.find((l) => l.current === "page");
  expect(active, `${label}: one current tab`).toBeDefined();
  expect(active!.text, `${label}: current tab name`).toBe(current === "live" ? "Live" : "Past games");
  expect(links.find((l) => l.text === "Past games")!.text, `${label}: Past games no count`).toBe("Past games");
  for (const link of links) {
    expect(link.width, `${label}: ${link.text} width`).toBeGreaterThanOrEqual(43.5);
    expect(link.height, `${label}: ${link.text} height`).toBeGreaterThanOrEqual(43.5);
  }
}

async function attachScreenshots(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((theme) => {
      document.documentElement.dataset["theme"] = theme;
    }, scheme);
    const path = testInfo.outputPath(`${name}-${scheme}-390x844.png`);
    await page.screenshot({ path });
    await testInfo.attach(`${name} ${scheme} at 390x844`, { path, contentType: "image/png" });
    await page.evaluate(() => {
      delete document.documentElement.dataset["theme"];
    });
  }
}

test("#259 Home at 390x844: 44 px targets and focus order", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the start-screen checks pin 390x844");
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Games" })).toHaveCount(0);
  await expectTouchTargets(page, "home");
  await expectNoSidewaysScroll(page, "home");
  await expect(page.getByRole("link", { name: "Host a game" })).toHaveText("Host a game");

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null) return { name: "", focusVisible: false, outlineStyle: "none", outlineWidth: 0 };
      const s = getComputedStyle(el);
      const label = el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent?.trim() ?? "";
      return { name: label, focusVisible: el.matches(":focus-visible"), outlineStyle: s.outlineStyle, outlineWidth: Number.parseFloat(s.outlineWidth) };
    });
    order.push(focused.name);
    expect(focused.focusVisible, `Home focus-visible on ${focused.name}`).toBe(true);
    expect(focused.outlineStyle, `Home focus ring drawn on ${focused.name}`).not.toBe("none");
    expect(focused.outlineWidth, `Home focus ring width on ${focused.name}`).toBeGreaterThan(0);
  }
  expect(order, "Home keyboard order").toEqual(["Room code", "Your name", "Paste a link", "Host a game"]);
  await attachScreenshots(page, testInfo, "home");
});

test("#259 Host home, Past games and Home switch at 390x844: create-first, filtered list, conditional Past games", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the start-screen checks pin 390x844");
  test.slow();
  await page.setViewportSize(PHONE);

  await page.goto("/host");
  await expect(page.getByRole("heading", { name: "Host a game" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Games" })).toHaveCount(0);
  await expectTouchTargets(page, "host signed out");
  await expectNoSidewaysScroll(page, "host signed out");
  await attachScreenshots(page, testInfo, "host-signed-out");

  await signInAsHost(page);
  await expect(page.getByRole("heading", { level: 1, name: "Your games" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create a game" })).toBeVisible();
  await expect(page.getByText("No games yet.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Past games" })).toHaveCount(0);
  await expectTouchTargets(page, "host signed in empty");
  await expectNoSidewaysScroll(page, "host signed in empty");

  const game = await createGame(page, "Maya");
  await page.goto("/host");
  const row = page.locator(`main[data-screen="host-home"] a[href="/g/${game.gameId}"]`);
  await expect(row).toBeVisible();
  const headingBox = await page.getByRole("heading", { name: "Create a game" }).boundingBox();
  const rowBox = await row.boundingBox();
  expect(headingBox!.y, "Create a game comes before the list").toBeLessThan(rowBox!.y);
  await expect(page.getByRole("link", { name: "Past games" })).toHaveCount(0);
  await expect(page.getByText("No games yet.")).toHaveCount(0);
  await expectTouchTargets(page, "host with unfinished game");
  await expectNoSidewaysScroll(page, "host with unfinished game");

  await page.goto(`/g/${game.gameId}`);
  await expect(page.locator('[data-screen="lobby"]')).toBeVisible();
  await openHostConsole(page);
  await page.getByRole("button", { name: "End game" }).click();
  const dialog = page.getByRole("dialog", { name: "End this game?" });
  await dialog.getByRole("button", { name: "End game" }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto("/host");
  await expect(page.locator('main[data-screen="host-home"] a[href^="/g/"]')).toHaveCount(0);
  await expect(page.getByText("No games yet.")).toBeVisible();
  const past = page.getByRole("link", { name: "Past games" });
  await expect(past).toHaveAttribute("href", "/games");
  const pastBox = await past.boundingBox();
  expect(pastBox!.width, "Past games link width").toBeGreaterThanOrEqual(43.5);
  expect(pastBox!.height, "Past games link height").toBeGreaterThanOrEqual(43.5);
  await expectTouchTargets(page, "host with finished game");
  await expectNoSidewaysScroll(page, "host with finished game");
  await attachScreenshots(page, testInfo, "host-signed-in");

  await page.goto("/games");
  await expect(page.getByRole("heading", { level: 1, name: "Past games" })).toBeVisible();
  await expectSwitch(page, "past", "past games");
  const rows = page.locator('main[data-screen="past-games"] a[href^="/g/"]');
  await expect(rows).toHaveCount(1);
  const rowText = (await rows.first().textContent()) ?? "";
  expect(rowText, "finished hosted row label").toContain("Ended");
  expect(rowText, "finished hosted row players").toContain("1 player");
  await expectTouchTargets(page, "past games");
  await expectNoSidewaysScroll(page, "past games");
  await attachScreenshots(page, testInfo, "past-games");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
  await expectSwitch(page, "live", "home with finished game known");
  await expect(page.locator('main[data-screen="home"] a[href^="/g/"]')).toHaveCount(0);
  await expectTouchTargets(page, "home with finished game known");
  await expectNoSidewaysScroll(page, "home with finished game known");
  await attachScreenshots(page, testInfo, "home-finished");

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const order: string[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null) return { name: "", focusVisible: false, outlineStyle: "none", outlineWidth: 0 };
      const s = getComputedStyle(el);
      const label = el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent?.trim() ?? "";
      return { name: label, focusVisible: el.matches(":focus-visible"), outlineStyle: s.outlineStyle, outlineWidth: Number.parseFloat(s.outlineWidth) };
    });
    order.push(focused.name);
    expect(focused.focusVisible, `Home switch focus-visible on ${focused.name}`).toBe(true);
    expect(focused.outlineStyle, `Home switch focus ring drawn on ${focused.name}`).not.toBe("none");
    expect(focused.outlineWidth, `Home switch focus ring width on ${focused.name}`).toBeGreaterThan(0);
  }
  expect(order, "Home with switch keyboard order").toEqual(["Room code", "Your name", "Paste a link", "Live", "Past games", "Host a game"]);
});
