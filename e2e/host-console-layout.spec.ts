import { TEXT_LIMITS } from "@dc/contracts";
import { expect, onlyInProject, test } from "./support/fixtures";
import { HOST_CONSOLE, createGame, joinByCode, openHostConsole, signInAsHost } from "./support/game";

// E-6 (#200/#277; LLD 7 section 7.5), Pixel 390x844: each player name up to TEXT_LIMITS.name (a 24-code-point mixed-case
// Latin name plus a short one) renders on one line without clipping or overflow, its action buttons sit side by side in a
// row beneath it with the short visible labels and full accessible names, and every visible host-console button and link
// is at least 44x44 px. The stacked row, wrap/break and no-clip CSS classes are owned by `HostConsole.test.tsx` (U1); axe
// is owned by the a11y host-console scan. The test keeps its E-6 title.
test.slow();

test("E-6 host console player rows stack names above 44 px side-by-side actions at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the host console to 390x844");
  const viewport = { width: 390, height: 844 };
  const targetMin = 44;
  const subpixel = 0.01;
  const hostName = "Maya";
  const shortName = "Ana";
  const longName = "AlexandriaMontgomeryLeeX";
  await page.setViewportSize(viewport);
  expect([...longName]).toHaveLength(TEXT_LIMITS.name);
  await signInAsHost(page);
  const game = await createGame(page, hostName);
  const ana = await device();
  const long = await device();
  await joinByCode(ana, game.code, shortName);
  await joinByCode(long, game.code, longName);
  await openHostConsole(page);
  await expect(page.locator(HOST_CONSOLE)).toBeVisible();

  const rows = page.locator(`${HOST_CONSOLE} ul[aria-label="Players"] > li`);
  await expect(rows).toHaveCount(3);
  await expect(rows.locator("[data-name]")).toHaveText([hostName, shortName, longName]);
  const layout = await rows.evaluateAll((items) => items.map((row) => {
    const name = row.querySelector<HTMLElement>("[data-name]")!;
    const range = document.createRange();
    range.selectNodeContents(name);
    const textRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const lineTops = [...new Set(textRects.map((r) => Math.round(r.top)))];
    const box = name.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const topLine = row.children[0];
    const badges = topLine ? [...topLine.querySelectorAll("span:not([data-name])")].map((s) => (s.textContent ?? "").trim()) : [];
    const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")].map((b) => {
      const rect = b.getBoundingClientRect();
      return { text: (b.textContent ?? "").trim(), label: b.getAttribute("aria-label"), top: rect.top, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    });
    return {
      name: name.textContent ?? "",
      badges,
      lineTops,
      scrollWidth: name.scrollWidth,
      clientWidth: name.clientWidth,
      nameLeft: box.left,
      nameRight: box.right,
      nameBottom: box.bottom,
      textLeft: Math.min(...textRects.map((r) => r.left)),
      textRight: Math.max(...textRects.map((r) => r.right)),
      rowLeft: rowBox.left,
      rowRight: rowBox.right,
      buttons,
    };
  }));
  expect(layout.map((row) => row.name)).toEqual([hostName, shortName, longName]);
  for (const row of layout) {
    expect(row.lineTops, `${row.name}: renders on one line`).toHaveLength(1);
    expect(row.scrollWidth, `${row.name}: no horizontal overflow`).toBeLessThanOrEqual(row.clientWidth + 1);
    expect(row.nameLeft, `${row.name}: name inside row`).toBeGreaterThanOrEqual(row.rowLeft - 1);
    expect(row.nameRight, `${row.name}: name inside row`).toBeLessThanOrEqual(row.rowRight + 1);
    expect(row.textLeft, `${row.name}: text inside viewport`).toBeGreaterThanOrEqual(-1);
    expect(row.textRight, `${row.name}: text inside viewport`).toBeLessThanOrEqual(viewport.width + 1);
    expect(row.textRight, `${row.name}: text inside row`).toBeLessThanOrEqual(row.rowRight + 1);
  }
  const hostRow = layout.filter((row) => row.badges.includes("Host"));
  expect(hostRow, "one host row identified by its Host badge").toHaveLength(1);
  expect(hostRow[0]!.badges).toEqual(expect.arrayContaining(["You", "Host"]));
  expect(hostRow[0]!.buttons, "host row has no player action buttons").toHaveLength(0);
  const actionRows = layout.filter((row) => row.buttons.length > 0);
  expect(actionRows.map((row) => row.name)).toEqual([shortName, longName]);
  for (const row of actionRows) {
    expect(row.buttons.map((b) => b.text), `${row.name}: visible labels`).toEqual(["Reissue link", "Remove"]);
    expect(row.buttons.map((b) => b.label), `${row.name}: accessible names`).toEqual([`Reissue link for ${row.name}`, `Remove ${row.name}`]);
    const [first, second] = row.buttons as [typeof row.buttons[number], typeof row.buttons[number]];
    expect(Math.abs(first.top - second.top), `${row.name}: buttons share a row`).toBeLessThanOrEqual(1);
    expect(first.right, `${row.name}: buttons side by side`).toBeLessThanOrEqual(second.left + 1);
    expect(first.top, `${row.name}: actions beneath name`).toBeGreaterThanOrEqual(row.nameBottom - 1);
    expect(second.top, `${row.name}: actions beneath name`).toBeGreaterThanOrEqual(row.nameBottom - 1);
    for (const button of row.buttons) {
      expect(button.width, `${row.name} ${button.text} width`).toBeGreaterThanOrEqual(targetMin - subpixel);
      expect(button.height, `${row.name} ${button.text} height`).toBeGreaterThanOrEqual(targetMin - subpixel);
    }
  }

  const targets = await page.locator(`${HOST_CONSOLE} button, ${HOST_CONSOLE} a`).evaluateAll((els) =>
    els.flatMap((el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") return [];
      return [{
        tag: el.tagName.toLowerCase(),
        name: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40),
        width: box.width,
        height: box.height,
      }];
    }),
  );
  expect(targets.length, "host-console has visible targets").toBeGreaterThan(0);
  expect(targets.filter((t) => t.width < targetMin - subpixel || t.height < targetMin - subpixel), "host-console targets under 44x44").toEqual([]);
});
