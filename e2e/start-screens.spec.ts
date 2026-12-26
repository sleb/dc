import type { Page, TestInfo } from "@playwright/test";
import { scan } from "./support/a11y";
import { expect, onlyInProject, test } from "./support/fixtures";
import { createGame, openHostConsole, signInAsHost } from "./support/game";

// #259 (LLD 7 sections 2.2, 7.2, 9.1, 11.2 and 11.3): Home, Past games and Host home in the M6 pixel start-screen style at
// 390x844: the shared Games switch, 44 px targets, ink borders/hard shadows/gold current state, keyboard order and visible
// focus, no sideways scroll, axe in light and dark, and 390x844 light/dark screenshots for the eye check (no pixel diff).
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

/** Every text field/select, button and field label in the screen carries the pixel look on the shared tokens. */
async function expectPixelControls(page: Page, label: string): Promise<void> {
  const read = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.borderColor = "var(--color-card-edge)";
    document.body.append(probe);
    const tokens = { edge: getComputedStyle(probe).borderTopColor };
    probe.remove();
    const main = document.querySelector("main[data-screen]")!;
    const describe = (el: HTMLElement) => {
      const s = getComputedStyle(el);
      return {
        borderWidth: s.borderTopWidth,
        borderColor: s.borderTopColor,
        boxShadow: s.boxShadow,
        transform: s.textTransform,
        font: s.fontFamily,
        height: el.getBoundingClientRect().height,
      };
    };
    const fields = [...main.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not([type=radio]), select")];
    const buttons = [...main.querySelectorAll<HTMLElement>("button")];
    const links = [...main.querySelectorAll<HTMLElement>("a")].filter((a) => a.getBoundingClientRect().width > 0);
    const labels = [...main.querySelectorAll<HTMLElement>("label")].filter((l) => l.getBoundingClientRect().width > 0);
    return { tokens, fields: fields.map(describe), buttons: buttons.map(describe), links: links.map(describe), labels: labels.map(describe) };
  });
  for (const field of read.fields) {
    expect(field.borderWidth, `${label}: field ink border`).toBe("3px");
    expect(field.borderColor, `${label}: field ink colour`).toBe(read.tokens.edge);
    expect(field.boxShadow, `${label}: field hard shadow`).toContain(read.tokens.edge);
    expect(field.boxShadow, `${label}: field hard shadow offset`).toContain("3px");
    expect(field.height, `${label}: field height`).toBeGreaterThanOrEqual(43.5);
    expect(field.font, `${label}: field mono`).toMatch(/mono/i);
  }
  for (const button of read.buttons) {
    expect(button.borderWidth, `${label}: button ink border`).toBe("3px");
    expect(button.borderColor, `${label}: button ink colour`).toBe(read.tokens.edge);
    expect(button.boxShadow, `${label}: button hard shadow`).toContain(read.tokens.edge);
    expect(button.transform, `${label}: button uppercase`).toBe("uppercase");
    expect(button.font, `${label}: button mono`).toMatch(/mono/i);
  }
  for (const link of read.links) expect(link.height, `${label}: link height`).toBeGreaterThanOrEqual(43.5);
  for (const labelText of read.labels) {
    expect(labelText.transform, `${label}: label uppercase`).toBe("uppercase");
    expect(labelText.font, `${label}: label mono`).toMatch(/mono/i);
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
  const read = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Games"]')!;
    const probe = document.createElement("span");
    probe.style.borderColor = "var(--color-card-edge)";
    probe.style.backgroundColor = "var(--color-result-gold)";
    probe.style.color = "var(--color-card-edge)";
    document.body.append(probe);
    const s = getComputedStyle(probe);
    const tokens = { edge: s.borderTopColor, gold: s.backgroundColor, ink: s.color };
    probe.remove();
    return {
      tokens,
      links: [...nav.querySelectorAll("a")].map((a) => {
        const cs = getComputedStyle(a);
        const r = a.getBoundingClientRect();
        return {
          text: a.textContent ?? "",
          current: a.getAttribute("aria-current"),
          background: cs.backgroundColor,
          color: cs.color,
          borderWidth: cs.borderTopWidth,
          borderColor: cs.borderTopColor,
          boxShadow: cs.boxShadow,
          transform: cs.textTransform,
          font: cs.fontFamily,
          width: r.width,
          height: r.height,
        };
      }),
    };
  });
  const active = read.links.find((l) => l.current === "page");
  expect(active, `${label}: one current tab`).toBeDefined();
  expect(active!.text, `${label}: current tab name`).toBe(current === "live" ? "Live" : "Past games");
  expect(active!.background, `${label}: gold current tab`).toBe(read.tokens.gold);
  expect(active!.color, `${label}: ink current tab text`).toBe(read.tokens.ink);
  expect(read.links.find((l) => l.text === "Past games")!.text, `${label}: Past games no count`).toBe("Past games");
  for (const link of read.links) {
    expect(link.width, `${label}: ${link.text} width`).toBeGreaterThanOrEqual(43.5);
    expect(link.height, `${label}: ${link.text} height`).toBeGreaterThanOrEqual(43.5);
    expect(link.borderWidth, `${label}: ${link.text} ink border`).toBe("3px");
    expect(link.borderColor, `${label}: ${link.text} ink colour`).toBe(read.tokens.edge);
    expect(link.boxShadow, `${label}: ${link.text} hard shadow`).toContain(read.tokens.edge);
    expect(link.transform, `${label}: ${link.text} uppercase`).toBe("uppercase");
    expect(link.font, `${label}: ${link.text} mono`).toMatch(/mono/i);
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

test("#259 Home is pixel-styled at 390x844 with 44 px targets, focus order and axe in both schemes", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the start-screen checks pin 390x844");
  await page.setViewportSize(PHONE);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Games" })).toHaveCount(0);
  await expectTouchTargets(page, "home");
  await expectNoSidewaysScroll(page, "home");
  await expectPixelControls(page, "home");

  const read = await page.evaluate(() => {
    const main = document.querySelector('main[data-screen="home"]')!;
    const code = main.querySelector<HTMLInputElement>("input")!;
    const label = main.querySelector<HTMLElement>("label")!;
    const paste = [...main.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Paste a link")!;
    const host = main.querySelector<HTMLAnchorElement>('a[href="/host"]')!;
    const s = (el: Element) => getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.borderColor = "var(--color-card-edge)";
    document.body.append(probe);
    const edge = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return {
      edge,
      code: { height: code.getBoundingClientRect().height, borderWidth: s(code).borderTopWidth, borderColor: s(code).borderTopColor, boxShadow: s(code).boxShadow, font: s(code).fontFamily },
      label: { transform: s(label).textTransform, font: s(label).fontFamily },
      paste: { height: paste.getBoundingClientRect().height, borderWidth: s(paste).borderTopWidth, borderColor: s(paste).borderTopColor, boxShadow: s(paste).boxShadow, transform: s(paste).textTransform, font: s(paste).fontFamily },
      host: { height: host.getBoundingClientRect().height, text: host.textContent, boxShadow: s(host).boxShadow },
    };
  });
  expect(read.code.height, "room code field height").toBeGreaterThanOrEqual(43.5);
  expect(read.code.borderWidth, "room code ink border").toBe("3px");
  expect(read.code.borderColor, "room code ink colour").toBe(read.edge);
  expect(read.code.boxShadow, "room code hard shadow").toContain(read.edge);
  expect(read.code.font, "room code mono").toMatch(/mono/i);
  expect(read.label.transform, "field label uppercase").toBe("uppercase");
  expect(read.label.font, "field label mono").toMatch(/mono/i);
  expect(read.paste.height, "Paste a link height").toBeGreaterThanOrEqual(43.5);
  expect(read.paste.borderWidth, "Paste a link ink border").toBe("3px");
  expect(read.paste.boxShadow, "Paste a link hard shadow").toContain(read.edge);
  expect(read.paste.transform, "Paste a link uppercase").toBe("uppercase");
  expect(read.host.height, "Host a game height").toBeGreaterThanOrEqual(43.5);
  expect(read.host.text, "Host a game label").toBe("Host a game");
  expect(read.host.boxShadow, "Host a game hard shadow").toContain(read.edge);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const focusColor = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-focus)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      const label = el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent?.trim() ?? "";
      return { name: label, outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, outlineColor: s.outlineColor };
    });
    order.push(focused.name);
    expect(focused.outlineWidth, `Home focus ring width on ${focused.name}`).toBe("3px");
    expect(focused.outlineStyle, `Home focus ring style on ${focused.name}`).toBe("solid");
    expect(focused.outlineColor, `Home focus ring colour on ${focused.name}`).toBe(focusColor);
  }
  expect(order, "Home keyboard order").toEqual(["Room code", "Your name", "Paste a link", "Host a game"]);
  await scan(page, "#259 home fresh 390x844");
  await attachScreenshots(page, testInfo, "home");
});

test("#259 Host home, Past games and Home switch at 390x844: create-first, filtered list, conditional Past games, axe", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the start-screen checks pin 390x844");
  test.slow();
  await page.setViewportSize(PHONE);

  await page.goto("/host");
  await expect(page.getByRole("heading", { name: "Host a game" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Games" })).toHaveCount(0);
  await expectTouchTargets(page, "host signed out");
  await expectNoSidewaysScroll(page, "host signed out");
  await expectPixelControls(page, "host signed out");
  await scan(page, "#259 host signed out 390x844");
  await attachScreenshots(page, testInfo, "host-signed-out");

  await signInAsHost(page);
  await expect(page.getByRole("heading", { level: 1, name: "Your games" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create a game" })).toBeVisible();
  await expect(page.getByText("No games yet.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Past games" })).toHaveCount(0);
  await expectTouchTargets(page, "host signed in empty");
  await expectNoSidewaysScroll(page, "host signed in empty");
  await expectPixelControls(page, "host signed in empty");
  await scan(page, "#259 host signed in empty 390x844");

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
  await expectPixelControls(page, "host with finished game");
  await scan(page, "#259 host signed in finished 390x844");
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
  await expectPixelControls(page, "past games");
  await scan(page, "#259 past games 390x844");
  await attachScreenshots(page, testInfo, "past-games");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
  await expectSwitch(page, "live", "home with finished game known");
  await expect(page.locator('main[data-screen="home"] a[href^="/g/"]')).toHaveCount(0);
  await expectTouchTargets(page, "home with finished game known");
  await expectNoSidewaysScroll(page, "home with finished game known");
  await scan(page, "#259 home finished known 390x844");
  await attachScreenshots(page, testInfo, "home-finished");

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const focusColor = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-focus)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  const order: string[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      const label = el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent?.trim() ?? "";
      return { name: label, outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, outlineColor: s.outlineColor };
    });
    order.push(focused.name);
    expect(focused.outlineWidth, `Home switch focus ring width on ${focused.name}`).toBe("3px");
    expect(focused.outlineStyle, `Home switch focus ring style on ${focused.name}`).toBe("solid");
    expect(focused.outlineColor, `Home switch focus ring colour on ${focused.name}`).toBe(focusColor);
  }
  expect(order, "Home with switch keyboard order").toEqual(["Room code", "Your name", "Paste a link", "Live", "Past games", "Host a game"]);
});
