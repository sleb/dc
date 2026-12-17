import type { Page } from "@playwright/test";
import { TEXT_LIMITS } from "@dc/contracts";
import { scan } from "./support/a11y";
import { expect, test } from "./support/fixtures";
import {
  HOST_CONSOLE, createGame, gameKeys, joinByCode, openHostConsole, personalLink, registryEntry, seedGameKeys, signInAsHost, writeCards,
} from "./support/game";

test.slow();
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const GONE = '[data-screen="gone"]';
const DEPARTED = '[data-screen="departed"]';
const write = (page: Page) => page.locator('[data-screen="write"]');

const visible = (page: Page, selector: string) => page.locator(selector).isVisible().catch(() => false);

async function waitForScreen(pages: Page[], selector: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (await visible(p, selector)) return (found = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  return found!;
}

async function playNonJudges(pages: Page[]): Promise<void> {
  for (const p of pages) {
    if (!(await visible(p, '[data-screen="hand"]'))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
  }
}

// E-1 (E3, E6, E10): the judge stalls after the reveal; the host passes judging and the next judge picks from the same cards.
test("a stalled judge is passed by the host and the next judge picks", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  const pages = [page, ana, sam];
  for (const p of pages) await writeCards(p);
  // Finish writing scrolls into the first round on each device; wait for hand/judgeWait before playing.
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });

  await playNonJudges(pages);
  const before = await waitForScreen(pages, '[data-screen="judgeReveal"]');
  const oldCards = await before.locator('[data-screen="judgeReveal"] [role="radio"]').allInnerTexts();
  expect(oldCards.length).toBeGreaterThan(0);

  await openHostConsole(page);
  await page.getByRole("button", { name: "Pass judging" }).click();
  const dialog = page.getByRole("dialog", { name: "Pass judging?" });
  expect(await dialog.textContent()).toContain("The next player judges using the same cards.");
  await dialog.getByRole("button", { name: "Pass judging" }).click();

  // A fresh navigation makes every device read the new judge assignment.
  for (const p of pages) await p.goto(`/g/${game.gameId}`);
  let next: Page | undefined;
  await expect.poll(async () => {
    for (const p of pages) if (p !== before && (await visible(p, '[data-screen="judgeReveal"]'))) return (next = p), true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
  const nextCards = await next!.locator('[data-screen="judgeReveal"] [role="radio"]').allInnerTexts();
  // Passing judging returns the new judge's own card to their hand, so the reveal keeps every other card in the same
  // order: nextCards must equal oldCards with exactly one entry removed.
  const oneRemoved = oldCards.some((_, i) => JSON.stringify([...oldCards.slice(0, i), ...oldCards.slice(i + 1)]) === JSON.stringify(nextCards));
  expect(oneRemoved).toBe(true);
  await next!.locator('[data-screen="judgeReveal"] [role="radio"]').first().click();
  await next!.getByRole("button", { name: /^Pick "/ }).click();
  // The result only has to appear: no assertions follow that would need it held open, so no trailing hold is added.
  await expect.poll(async () => {
    for (const p of pages) if (await visible(p, "[data-result]")) return true;
    return false;
  }, { timeout: 30_000 }).toBe(true);
});

// E-2 (E5): the old device loses its seat and the console shows the new link. The Auth emulator grants a refresh even
// after `revokeRefreshTokens` (LLD 4 section 6.1), so a reload can keep the old session on its cached lobby (LLD 7 section
// 3.3: a forced refresh that succeeds is not a revocation). The stale `ep` claim is what the server rejects, on the next
// command: `leave` answers NOT_AUTHORIZED/seat_revoked and the device lands on NeedsLink.
test("a reissue sends the old device to NeedsLink and shows the new link", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(await device(), game.code, "Sam");

  const link = await personalLink(ana);
  const second = await device();
  await second.goto(link);
  await expect(second.locator('[data-screen="lobby"]')).toBeVisible();

  await openHostConsole(page);
  await page.getByRole("button", { name: "Reissue link for Ana" }).click();
  const dialog = page.getByRole("dialog", { name: "Reissue link for Ana" });
  await dialog.getByRole("button", { name: "Reissue link" }).click();
  const sheet = page.getByRole("dialog", { name: "New link for Ana" });
  const newLink = (await sheet.locator("[data-new-link]").textContent()) ?? "";
  expect(newLink).toMatch(new RegExp(`/g/${game.gameId}#k=[A-Za-z0-9_-]{22}$`));
  expect(newLink).not.toBe(link);

  await second.getByRole("link", { name: "My seat" }).click();
  await expect(second.locator('[data-screen="me"]')).toBeVisible();
  await second.getByRole("button", { name: "Leave game" }).click();
  await second.getByRole("dialog", { name: "Leave this game?" }).getByRole("button", { name: "Leave" }).click();
  await expect(second.locator('[data-screen="needs-link"]')).toBeVisible({ timeout: 30_000 });
  await expect(second.getByText("Your link was replaced. Open the new link from the host.")).toBeVisible();
});

// E-3 (E7, WC15): removal clears that device's four key families and leaves another game's keys alone.
test("a mid-game removal clears that device's game keys and shows Departed", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(write(p)).toBeVisible();

  const other = "ZzYyXxWwVvUuTtSsRrQq";
  await seedGameKeys(sam, game.gameId, other);
  await openHostConsole(page);
  await page.getByRole("button", { name: "Remove Sam" }).click();
  await page.getByRole("dialog", { name: "Remove Sam" }).getByRole("button", { name: "Remove" }).click();
  await expect(sam.locator(DEPARTED)).toBeVisible({ timeout: 30_000 });

  await expect.poll(async () => gameKeys(sam, game.gameId), { timeout: 10_000 }).toEqual({ local: [], session: [] });
  const kept = await sam.evaluate((other) => ({
    local: [`dc.draft.${other}`, `dc.votes.${other}`].every((k) => localStorage.getItem(k) !== null),
    session: [`dc.sel.${other}.1`, `dc.intent.${other}.host`].every((k) => sessionStorage.getItem(k) !== null),
  }), other);
  expect(kept).toEqual({ local: true, session: true });
});

// E-4 (conflict 23 open-tab half, WC15): delete sends every open device to Gone and drops the host's registry entry.
test("a delete sends every open device to Gone and clears the host's registry entry", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ana, sam]) await expect(write(p)).toBeVisible();

  await openHostConsole(page);
  await page.getByRole("button", { name: "Delete game..." }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this game?" });
  await dialog.getByLabel("Room code").fill(game.code);
  await dialog.getByRole("button", { name: "Delete game" }).click();

  for (const p of [page, ana, sam]) {
    await expect(p.locator(GONE)).toBeVisible({ timeout: 60_000 });
    await expect(p.getByRole("heading", { name: "This game was deleted" })).toBeVisible();
  }
  await expect.poll(async () => registryEntry(page, game.gameId), { timeout: 15_000 }).toBeNull();
});

// E-5 (6.5a, #162): the host turns Pitch off in the lobby and a seat's Hand has no pitch field. The lobby axe scan in
// a11y.spec.ts (X1) covers the control (it is part of the host lobby). Written here, run at the slice gate.
test("the host turns Pitch off in the lobby and a seat's hand has no pitch field", async ({ page, device }) => {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");

  const pitch = page.getByRole("checkbox", { name: "Pitch" });
  await expect(pitch).toBeChecked();
  // click(), not check()/uncheck(): the box is controlled, so the state flips only after the server round trip.
  await pitch.click();
  await expect(pitch).not.toBeChecked();
  await pitch.click(); // re-ticking sends the current variants with pitch on
  await expect(pitch).toBeChecked();
  await pitch.click();
  await expect(pitch).not.toBeChecked();

  await page.getByRole("button", { name: "Start game" }).click();
  const pages = [page, ana, sam];
  for (const p of pages) await writeCards(p);
  const seat = await waitForScreen(pages, '[data-screen="hand"]');
  await seat.locator('[data-screen="hand"] [role="radio"]').first().click();
  await expect(seat.getByRole("button", { name: /^Play "/ })).toBeVisible();
  await expect(seat.getByLabel(/^pitch/i)).toHaveCount(0);
});


// E-6 (#200; LLD 7 section 7.5): at 390x844 each player name up to TEXT_LIMITS.name (a 24-code-point mixed-case Latin
// name plus a short one) renders on one line with no mid-word break, its action buttons sit side by side in a row beneath
// it with the short visible labels and full accessible names, every visible host-console button and link is at least
// 44x44 px, and axe passes in light and dark. Written red at base; run at the slice gate.
test("E-6 host console player rows stack names above 44 px side-by-side actions at 390x844", async ({ page, device }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const longName = "AlexandriaMontgomeryLeeX";
  expect([...longName]).toHaveLength(TEXT_LIMITS.name);
  await signInAsHost(page);
  const game = await createGame(page, "Maya");
  const ana = await device();
  const long = await device();
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(long, game.code, longName);
  await openHostConsole(page);
  await expect(page.locator(HOST_CONSOLE)).toBeVisible();

  const rows = page.locator(`${HOST_CONSOLE} ul[aria-label="Players"] > li`);
  await expect(rows).toHaveCount(3);
  await expect(rows.locator("[data-name]")).toHaveText(["Maya", "Ana", longName]);
  const layout = await rows.evaluateAll((items) => items.map((row) => {
    const name = row.querySelector<HTMLElement>("[data-name]")!;
    const range = document.createRange();
    range.selectNodeContents(name);
    const lineTops = [...new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)))];
    const box = name.getBoundingClientRect();
    const style = getComputedStyle(name);
    const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")].map((b) => {
      const rect = b.getBoundingClientRect();
      return { text: (b.textContent ?? "").trim(), label: b.getAttribute("aria-label"), top: rect.top, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    });
    return { name: name.textContent ?? "", lineTops, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap, nameBottom: box.bottom, buttons };
  }));
  expect(layout.map((row) => row.name)).toEqual(["Maya", "Ana", longName]);
  for (const row of layout) {
    expect(row.lineTops, `${row.name}: renders on one line`).toHaveLength(1);
    expect(row.wordBreak, `${row.name}: no break-all`).not.toBe("break-all");
    expect(row.overflowWrap, `${row.name}: overflow-wrap`).toBe("anywhere");
  }
  for (const row of layout.filter((r) => r.name !== "Maya")) {
    expect(row.buttons.map((b) => b.text), `${row.name}: visible labels`).toEqual(["Reissue link", "Remove"]);
    expect(row.buttons.map((b) => b.label), `${row.name}: accessible names`).toEqual([`Reissue link for ${row.name}`, `Remove ${row.name}`]);
    const [first, second] = row.buttons as [typeof row.buttons[number], typeof row.buttons[number]];
    expect(Math.abs(first.top - second.top), `${row.name}: buttons share a row`).toBeLessThanOrEqual(1);
    expect(first.right, `${row.name}: buttons side by side`).toBeLessThanOrEqual(second.left + 1);
    expect(first.top, `${row.name}: actions beneath name`).toBeGreaterThanOrEqual(row.nameBottom - 1);
    expect(second.top, `${row.name}: actions beneath name`).toBeGreaterThanOrEqual(row.nameBottom - 1);
    for (const button of row.buttons) {
      expect(button.width, `${row.name} ${button.text} width`).toBeGreaterThanOrEqual(44);
      expect(button.height, `${row.name} ${button.text} height`).toBeGreaterThanOrEqual(44);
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
        width: Math.round(box.width),
        height: Math.round(box.height),
      }];
    }),
  );
  expect(targets.length, "host-console has visible targets").toBeGreaterThan(0);
  expect(targets.filter((t) => t.width < 44 || t.height < 44), "host-console targets under 44x44").toEqual([]);
  await scan(page, "host-console");
});
