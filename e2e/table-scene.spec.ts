import { bothProjects, expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import type { Page, TestInfo } from "@playwright/test";
import { createRequire } from "node:module";
import { Avatar } from "../apps/web/src/table/Avatar";
import { SHAPES, spriteFor, type Shape } from "../apps/web/src/table/sprite";
import { createGame, dismissResult, expectPlayers, joinByCode, openHostConsole, signInAsHost, writeCards } from "./support/game";
import { reachHand, reachJudging } from "./support/fold";
import { ADULT_GREEN } from "../packages/engine/src/content/adult";
import { FAMILY_GREEN } from "../packages/engine/src/content/family";
import { FELT_GREEN_RADIUS, feltGreenFontPx, GREEN_AREA_FULL_PX, GREEN_AREA_PX, MEASURED_1280x720, POOL_TOP, POOL_WIDTH, TABLE_CLEARANCE_PX } from "../apps/web/src/table/slots";
import { RESULT_LAYOUT, RESULT_SPARKLES } from "../apps/web/src/table/resultLayout";

// V8 (#158; LLD 7 sections 7.1a and 11.3): four seats on the table scene at 390x844 and a 360 px phone: every seat inside the table box, nothing wider than the viewport, no private text, and axe in both schemes. Desktop's 360 px table column has the same geometry; table-clearance owns the 1280x720 desktop clearance.
test.slow();

/** #196: wait until no CSS/WAAPI animation runs (avatars are still under reduced motion), so reads and shots are settled. */
const settled = (page: Page) => expect.poll(() => page.evaluate(() => document.getAnimations().length), { timeout: 10_000 }).toBe(0);

test("four seats fit the table at 390x844 and 360x800 and pass axe in both schemes", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "390x844 and the 360 px phone cover the full-seat geometry; desktop's 360 px table column has the same geometry and its clearance is owned by table-clearance at 1280x720");
  // #196 slice-gate fix: the 120 px full-seat stack fits exactly, so geometry reads must not race the idle avatar-bob animation.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);

  await expect(page.locator("[data-table-scene]")).toBeVisible();
  const seats = page.locator("ol[aria-label='Seats at the table'] > li");
  await expect(seats).toHaveCount(4);
  await settled(page);
  // The 390x844 phone, then a 360 px phone: the side seats of four must stay inside the box and the page.
  const fits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const box = (await page.locator("ol[aria-label='Seats at the table']").boundingBox())!;
    for (const seat of await seats.all()) {
      // Nothing inside a seat may be clipped: badges, name, score and caption all fit (the three-badge worst case is the
      // same box; the #196 full-seat badge area wraps chips into at most two rows inside SEAT_LINES_PX.badges 25 px).
      expect(await seat.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "seat content is clipped").toBe(true);
      const b = (await seat.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(b.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 1);
      // #180: the framed avatar tile stays inside its seat box.
      const tile = (await seat.locator("[data-avatar]").boundingBox())!;
      expect(tile.x, "avatar tile outside seat").toBeGreaterThanOrEqual(b.x - 0.5);
      expect(tile.y, "avatar tile outside seat").toBeGreaterThanOrEqual(b.y - 0.5);
      expect(tile.x + tile.width, "avatar tile outside seat").toBeLessThanOrEqual(b.x + b.width + 0.5);
      expect(tile.y + tile.height, "avatar tile outside seat").toBeLessThanOrEqual(b.y + b.height + 0.5);
    }
  };
  await fits();
  await page.setViewportSize({ width: 360, height: 800 });
  await fits();
  await expect(page.locator("main")).toHaveCount(1);
  await scan(page, "lobby on the table");
});

// W10 (#160; LLD 7 section 7.1a): four seats in the WRITING scene on the phone project: a meter and a "Writing n of 10" caption on every
// seat, nothing clipped (the caption slot's inner box included), nothing wider than the viewport, and axe in both schemes. Desktop's
// 360 px table column has the same geometry; a11y owns the both-project axe walk.
test("the writing scene's seat counts and meters fit and pass axe in both schemes", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the four-seat writing layout runs on the phone project; desktop's 360 px table column has the same geometry and a11y owns the both-project axe walk");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);
  await page.getByRole("button", { name: "Start game" }).click();

  await expect(page.locator('[data-screen="write"]')).toBeVisible();
  const seats = page.locator("ol[aria-label='Seats at the table'] > li");
  await expect(seats).toHaveCount(4);
  await expect(page.locator("ol[aria-label='Seats at the table'] [role='meter']")).toHaveCount(4);
  await expect(page.locator("ol[aria-label='Seats at the table'] [data-caption]").first()).toHaveText(/^Writing \d+ of 10$/);
  for (const tile of await page.locator("[data-avatar]").all()) {
    await expect(tile).toHaveAttribute("data-loop", "writing");
    await expect(tile).toHaveAttribute("data-pose", "writing");
    expect(await tile.getAttribute("class")).toContain("avatar-writing");
  }
  await expect(page.locator("[data-avatar] [data-pose-accent='pencil']")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const seat of await seats.all()) {
    expect(await seat.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "seat content is clipped").toBe(true);
    // The caption slot is its own clipping box (overflow hidden): the caption and the meter must fit it.
    const slot = seat.locator("[data-caption]").locator("..");
    expect(await slot.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), "caption slot is clipped").toBe(true);
  }
  await scan(page, "writing on the table");
});

// E1 (#161, amended #181 and #253; LLD 7 sections 7.1a and 11.3): the hand on the table at 390x844. Seat A plays by keyboard (one tab
// stop, arrows move focus only, Space selects, then the pitch field and Enter), seat B by pointer without a pitch. The confirm bar sits
// in the bottom third, a pointerdown on a card is not prevented and moves nothing, and a played seat says Played with its own play
// as an ordinary face-down back in the seat-less pool and no seat marker.
test("the hand plays by keyboard and by pointer at 390x844, and a played seat shows Played with a plain face-down pool card and no seat marker", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  const pages = [page, ana, sam];
  for (const p of pages) await expectPlayers(p, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await p.setViewportSize({ width: 390, height: 844 });
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });

  const players: Page[] = [];
  for (const p of pages) if (await p.locator('[data-screen="hand"]').isVisible()) players.push(p);
  expect(players).toHaveLength(2);
  const [keyboard, pointer] = players as [Page, Page];

  // Seat A: keyboard.
  const radios = keyboard.getByRole("radio");
  await expect(radios).toHaveCount(7);
  expect(await radios.evaluateAll((els) => els.filter((el) => (el as HTMLElement).tabIndex === 0).length)).toBe(1);
  await radios.first().focus();
  await keyboard.keyboard.press("ArrowDown");
  await expect(radios.nth(1)).toBeFocused();
  await expect(keyboard.getByRole("radio", { checked: true })).toHaveCount(0);
  await keyboard.keyboard.press("Space");
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await keyboard.keyboard.press("Tab"); // the hand is one tab stop: the next stop is the pitch field in the dock
  const dock = keyboard.locator("[data-pitch-dock]");
  const pitch = dock.getByLabel(/^pitch/i);
  await expect(pitch).toBeFocused();
  await expect(dock.locator("[data-pitch-count]")).toBeVisible();
  await keyboard.keyboard.type("so smooth");
  await keyboard.keyboard.press("Tab");
  const play = keyboard.getByRole("button", { name: /^Play "/ });
  await expect(play).toBeFocused();
  const bar = keyboard.locator("[data-confirm-bar]");
  await expect(bar.getByLabel(/^pitch/i)).toHaveCount(0);
  await expect(bar.getByRole("button", { name: /^Play "/ })).toBeVisible();
  const pitchBox = (await pitch.boundingBox())!;
  const box = (await bar.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(563);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  expect(pitchBox.y).toBeGreaterThanOrEqual(0);
  expect(pitchBox.y + pitchBox.height).toBeLessThanOrEqual(844 + 0.5);
  await expect(play).toBeInViewport();

  // Seat A plays first, while the round is still open, so the Submitted screen is stable to assert on (the second play moves everyone to judging).
  await keyboard.keyboard.press("Enter");
  await expect(keyboard.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  await expect(keyboard.getByRole("radio")).toHaveCount(0);
  await expect(keyboard.getByText(/^You played:/)).toHaveCount(1);
  await expect(keyboard.locator("ol[aria-label='Seats at the table'] [data-viewer] [data-caption]")).toHaveText("✓ Played");
  await expect(keyboard.locator("ol[aria-label='Seats at the table'] [data-facedown]")).toHaveCount(0);
  await expect(keyboard.locator("[data-facedown]")).toHaveCount(0);
  await expect(keyboard.locator("[data-area='pool'] [data-pool-card]")).toHaveCount(1);
  await expect(keyboard.locator("[data-area='pool'] [data-pool-card][data-pool-facedown]")).toHaveCount(1);
  await expect(keyboard.locator("[data-area='pool'] [data-pool-card]")).toHaveAttribute("data-pool-card", "");
  await expect(keyboard.locator("[data-area='pool'] [data-pool-card]")).toHaveAttribute("data-pose", "card");
  await expect(keyboard.locator("[data-area='pool'] [data-pool-card]")).toHaveText("");
  await expect(keyboard.locator("[data-pool-own], [data-yours]")).toHaveCount(0);
  expect(await keyboard.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Seat B: pointer, no pitch. A pointerdown on a card is not prevented and moves nothing.
  const card = pointer.getByRole("radio").nth(2);
  await card.hover(); // scrolls the card into view first: the box is viewport-relative, so measure after the scroll
  const before = await card.boundingBox();
  // Install the listener before pressing: starting evaluate and pressing without waiting lets the press beat the listener, and its promise then never settles.
  await pointer.evaluate(() => {
    Object.assign(window, {
      __dcPointerPrevented: new Promise<boolean>((resolve) => document.addEventListener("pointerdown", (e) => queueMicrotask(() => resolve(e.defaultPrevented)), { once: true })),
    });
  });
  await pointer.mouse.down();
  expect(await pointer.evaluate(() => (window as unknown as { __dcPointerPrevented: Promise<boolean> }).__dcPointerPrevented)).toBe(false);
  expect(await card.boundingBox()).toEqual(before);
  await pointer.mouse.up();
  await expect(card).toHaveAttribute("aria-checked", "true");
  await scan(pointer, "the hand on the table");
  await pointer.getByRole("button", { name: /^Play "/ }).click();
  // The second play completes the round, so the pointer seat moves on to judging: only its hand going away is stable here.
  await expect(pointer.locator('[data-screen="hand"]')).toHaveCount(0, { timeout: 30_000 });
});

// E1 (#179; LLD 7 section 7.1a): the felt is a circle at 390x844 and 1280x720, a lobby with one seat (a screenshot of each is attached for review).
test("the felt is a circle at 390x844 and 1280x720", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins its own 390x844 and 1280x720 viewports");
  await signInAsHost(page);
  await createGame(page, "Maya", { target: 2 });
  await expect(page.locator("[data-table-scene]")).toBeVisible();
  for (const [width, height] of [[390, 844], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    const felt = (await page.locator("[data-felt]").boundingBox())!;
    expect(Math.abs(felt.width - felt.height), `${width}x${height} felt ${felt.width}x${felt.height}`).toBeLessThanOrEqual(1);
    expect(felt.width).toBeLessThanOrEqual(480 + 1);
    // 6.9: the wrapper is a plain square box; the visible surface carries the circle and the felt fill.
    const surface = (await page.locator("[data-felt-surface]").boundingBox())!;
    expect(Math.abs(surface.width - felt.width), `${width}x${height} surface ${surface.width} wrapper ${felt.width}`).toBeLessThanOrEqual(1);
    expect(await page.locator("[data-felt-surface]").evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).not.toBe("0px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`table-${width}x${height}.png`) });
    await testInfo.attach(`table-${width}x${height}`, { path: testInfo.outputPath(`table-${width}x${height}.png`), contentType: "image/png" });
  }
});

// #194 (LLD 7 sections 7.1a, 9.1, 11.3): the felt surface renders the felt token green (light rgb(47, 107, 74), dark
// rgb(35, 82, 56)) with the felt-edge border at 390x844 for N=3 full, N=6 compact and N=10 compact, in light and dark.
// 390x844 viewport screenshots are attached for the slice-gate human eye check (no pixel-diff gate, ruling Q4a), and
// scan() runs axe in both schemes. Written red at the base (bg-felt has no CSS rule, so the fill is transparent); the
// Chromium run is the slice gate.
test("felt surface renders the felt tokens at 390x844 for N=3, 6 and 10 in light and dark (#194)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await page.setViewportSize({ width: 390, height: 844 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"];
  const joined = ["Maya"];
  const tokens = {
    light: { fill: "rgb(47, 107, 74)", edge: "rgb(20, 54, 38)" },
    dark: { fill: "rgb(35, 82, 56)", edge: "rgb(11, 32, 22)" },
  } as const;
  const check = async (count: number) => {
    await expectPlayers(page, joined);
    await expect(page.locator("ol[aria-label='Seats at the table'] > li")).toHaveCount(count);
    const surface = page.locator("[data-felt-surface]");
    await expect(surface).toBeVisible();
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
      const read = await surface.evaluate((el) => {
        const style = getComputedStyle(el);
        return { fill: style.backgroundColor, edge: style.borderTopColor };
      });
      expect(read.fill, `${count} seats ${scheme} felt fill`).toBe(tokens[scheme].fill);
      expect(read.edge, `${count} seats ${scheme} felt edge`).toBe(tokens[scheme].edge);
      const shot = testInfo.outputPath(`felt-${count}-${scheme}-390x844.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`felt ${count} seats ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
    }
    await page.evaluate(() => { delete document.documentElement.dataset["theme"]; });
    await scan(page, `felt ${count} seats at 390x844`);
  };
  for (const name of names.slice(0, 2)) {
    await joinByCode(await device(), game.code, name);
    joined.push(name);
  }
  await check(3);
  for (const name of names.slice(2, 5)) {
    await joinByCode(await device(), game.code, name);
    joined.push(name);
  }
  await check(6);
  for (const name of names.slice(5)) {
    await joinByCode(await device(), game.code, name);
    joined.push(name);
  }
  await check(10);
});

// #232 (LLD 7 section 7.1a, Scenes lobby/writing): at 390x844 with 3, 6 and 10 seats the aria-hidden decorative centre
// label [data-area="label"] is visible and clear of every seat in both lobby and writing, no deck renders, the whole table
// (felt plus seat list) has zero tab stops, and axe passes in light and dark with viewport screenshots attached.
for (const n of [3, 6, 10] as const) {
  test(`#232 felt centre label at 390x844 with ${n} seats in lobby and writing`, async ({ page, device }, testInfo) => {
    onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
    test.slow();
    test.setTimeout(240_000);
    await signInAsHost(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const game = await createGame(page, "Maya", { target: 2 });
    const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"];
    const joined = ["Maya"];
    let viewer = page;
    for (const name of names.slice(0, n - 1)) {
      const p = await device();
      await p.setViewportSize({ width: 390, height: 844 });
      await joinByCode(p, game.code, name);
      joined.push(name);
      viewer = p;
    }
    const check = async (phase: "lobby" | "writing", screen: string) => {
      await expect(viewer.locator(`[data-screen="${screen}"]`)).toBeVisible({ timeout: 30_000 });
      const label = viewer.locator("[data-area='label']");
      await expect(label, `${phase} N=${n} label`).toBeVisible();
      await expect(label, `${phase} N=${n} aria-hidden`).toHaveAttribute("aria-hidden", "true");
      expect(await viewer.locator("[data-area='deck']").count(), `${phase} N=${n} deck absent`).toBe(0);
      const read = await viewer.evaluate(() => {
        const box = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        };
        const labelEl = document.querySelector("[data-area='label']");
        const felt = document.querySelector("[data-felt]");
        const seatList = document.querySelector("ol[aria-label='Seats at the table']");
        const focusable = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
        const table = [felt, seatList];
        return {
          label: box(labelEl),
          felt: box(felt),
          seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map((el) => box(el)!),
          focusable: table.reduce((count, el) => count + (el === null ? 0 : el.querySelectorAll(focusable).length), 0),
          text: labelEl?.textContent ?? null,
          parentHidden: labelEl?.closest("[aria-hidden='true']") !== null,
        };
      });
      expect(read.label, `${phase} N=${n} label box`).not.toBeNull();
      expect(read.felt, `${phase} N=${n} felt box`).not.toBeNull();
      expect(read.label!.left, `${phase} N=${n} label inside felt left`).toBeGreaterThanOrEqual(read.felt!.left - 0.5);
      expect(read.label!.top, `${phase} N=${n} label inside felt top`).toBeGreaterThanOrEqual(read.felt!.top - 0.5);
      expect(read.label!.right, `${phase} N=${n} label inside felt right`).toBeLessThanOrEqual(read.felt!.right + 0.5);
      expect(read.label!.bottom, `${phase} N=${n} label inside felt bottom`).toBeLessThanOrEqual(read.felt!.bottom + 0.5);
      expect(read.parentHidden, `${phase} N=${n} inside aria-hidden felt`).toBe(true);
      expect(read.focusable, `${phase} N=${n} table focusable`).toBe(0);
      expect(read.seats.length, `${phase} N=${n} seats`).toBe(n);
      for (const [i, seat] of read.seats.entries()) {
        const overlap = read.label!.left < seat.right - 0.5 && seat.left < read.label!.right - 0.5 && read.label!.top < seat.bottom - 0.5 && seat.top < read.label!.bottom - 0.5;
        expect(overlap, `${phase} N=${n} label overlaps seat ${i}`).toBe(false);
      }
      if (phase === "lobby") {
        expect(read.text, `lobby N=${n} room code`).toContain(game.code);
        expect(read.text, `lobby N=${n} waiting line`).toContain("Waiting for the host to start.");
      } else {
        expect(read.text, `writing N=${n} title`).toContain("Writing");
        expect(read.text, `writing N=${n} count`).toContain(`0 of ${n} done`);
      }
      const shot = testInfo.outputPath(`centre-label-${phase}-${n}-390x844.png`);
      await viewer.screenshot({ path: shot });
      await testInfo.attach(`centre label ${phase} N=${n} at 390x844`, { path: shot, contentType: "image/png" });
      await scan(viewer, `centre label ${phase} N=${n} at 390x844`);
    };
    await expectPlayers(viewer, joined);
    await expectPlayers(page, joined);
    await check("lobby", "lobby");
    const start = page.getByRole("button", { name: "Start game" });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    await check("writing", "write");
  });
}

// #210 (LLD 7 sections 7.1a, 9.1, 11.3): the felt's rim, stripe and shadow at 390x844 in light, dark and paused. The shots are
// attached for the human eye check (no pixel diff, ruling Q4a); the test asserts the surface draws a stripe and a shadow, and
// that nothing overflows horizontally. The pause is the surface's `opacity-50` (the real pause is walked by table-a11y).
test("felt rim, stripe and shadow at 390x844 in light, dark and paused with no horizontal overflow (#210)", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
  await signInAsHost(page);
  await createGame(page, "Maya", { target: 2 });
  await page.setViewportSize({ width: 390, height: 844 });
  const surface = page.locator("[data-felt-surface]");
  await expect(surface).toBeVisible();
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} overflow`).toBe(true);
    const path = testInfo.outputPath(`felt-rim-${name}-390x844.png`);
    await page.screenshot({ path });
    await testInfo.attach(`felt rim ${name} at 390x844`, { path, contentType: "image/png" });
  };
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const read = await surface.evaluate((el) => { const s = getComputedStyle(el); return { image: s.backgroundImage, shadow: s.boxShadow }; });
    expect(read.image, `${scheme} stripe`).toContain("repeating-linear-gradient");
    expect(read.shadow, `${scheme} shadow`).not.toBe("none");
    await shot(scheme);
  }
  await surface.evaluate((el) => el.classList.add("opacity-50"));
  await shot("paused");
});

// A4 (#180): with reduced motion every avatar is one still frame: no animation class, no one-shot and no running animation.
test("reduced motion draws every avatar as one still frame and runs no animation", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the reduced-motion avatar markup and animation count are viewport-neutral; phone table geometry is owned by the pixel table-scene tests");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAsHost(page);
  await createGame(page, "Maya", { target: 2 });
  const avatars = page.locator("[data-avatar]");
  await expect(avatars).toHaveCount(1);
  for (const tile of await avatars.all()) {
    await expect(tile).toHaveAttribute("data-loop", "still");
    await expect(tile).toHaveAttribute("aria-hidden", "true");
    expect(await tile.getAttribute("class")).not.toContain("avatar-idle");
    expect(await tile.getAttribute("class")).not.toContain("avatar-shot");
    expect(await tile.getAttribute("data-one-shot")).toBeNull();
  }
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
});

// S4 (#181): reduced motion draws writing, thinking and played-waiting poses as still frames with static accents, schedules
// zero animations, puts the card in the pool and adds no flight or toss class.
test("reduced motion keeps thinking and played-waiting poses as still frames with no animation, flight or toss", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the reduced-motion poses and zero-animation checks are viewport-neutral; phone table geometry is owned by the pixel table-scene tests");
  test.slow();
  const [ana, sam] = [await device(), await device()];
  const pages = [page, ana, sam];
  for (const p of pages) await p.emulateMedia({ reducedMotion: "reduce" });
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await expectPlayers(page, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  for (const p of pages) {
    for (const tile of await p.locator("[data-avatar]").all()) {
      await expect(tile).toHaveAttribute("data-loop", "still");
      await expect(tile).toHaveAttribute("data-pose", "thinking");
      expect(await tile.getAttribute("class")).not.toMatch(/avatar-(idle|writing|think|bored|impatient|shot|toss)/);
    }
    await expect(p.locator("[data-avatar] [data-pose-accent='chin']")).toHaveCount(3);
    await expect.poll(() => p.evaluate(() => document.getAnimations().length)).toBe(0);
  }
  let actor: Page | undefined;
  for (const p of pages) if (await p.locator('[data-screen="hand"]').isVisible()) { actor = p; break; }
  expect(actor).toBeDefined();
  await actor!.locator('[role="radio"]').first().click();
  await actor!.getByRole("button", { name: /^Play "/ }).click();
  await expect(actor!.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  const me = actor!.locator("[data-viewer]");
  await expect(me.locator("[data-caption]")).toHaveText("✓ Played");
  await expect(me.locator("[data-avatar]")).toHaveAttribute("data-loop", "still");
  await expect(me.locator("[data-avatar]")).toHaveAttribute("data-pose", "waiting");
  await expect(me.locator("[data-avatar] [data-pose-accent='arms']")).toHaveCount(1);
  await expect(actor!.locator("[data-area='pool'] [data-pool-card]")).toHaveCount(1);
  await expect(actor!.locator("[data-area='pool'] [data-pool-card][data-pool-facedown]")).toHaveCount(1);
  await expect(actor!.locator("[data-area='pool'] [data-pool-card]")).toHaveAttribute("data-pose", "card");
  await expect(actor!.locator("[data-pool-own], [data-yours]")).toHaveCount(0);
  await expect(actor!.locator(".avatar-toss")).toHaveCount(0);
  await expect(actor!.locator("[data-flight='pool']")).toHaveCount(0);
  await expect.poll(() => actor!.evaluate(() => document.getAnimations().length)).toBe(0);
});

// E2 (#179): six and ten players draw compact plates at 360x800: no clipped plate, no overlap, nothing wider than the viewport, axe in both schemes.
test("six and ten compact seats fit a 360 px phone and pass axe in both schemes", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to the 360 px phone viewport");
  test.setTimeout(240_000);
  // #196 slice-gate fix: measure the static 32 px compact layout, not the animated idle tile.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"];
  const joined: string[] = ["Maya"];
  await page.setViewportSize({ width: 360, height: 800 });
  const check = async (count: number) => {
    await expectPlayers(page, joined);
    const seats = page.locator("ol[aria-label='Seats at the table'] > li");
    await expect(seats).toHaveCount(count);
    await expect(page.locator("ol[aria-label='Seats at the table'] > li[data-density='compact']")).toHaveCount(count);
    await settled(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const box = (await page.locator("ol[aria-label='Seats at the table']").boundingBox())!;
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (const seat of await seats.all()) {
      // The plate does not clip (#219: the leader, host and late-joiner chip row straddles its bottom edge by at most the 4 px
      // MARKER_ZONE.bottom overhang, so scroll metrics no longer apply). Instead: every in-flow or absolute child except the chip row
      // and the sr-only text sits inside the plate, name and score are not truncated mid-glyph by width, and the chip row stays within
      // its sides and 5 px (overhang plus the 1 px tolerance) below the plate.
      const clipped = await seat.evaluate((el) => {
        const plate = el.getBoundingClientRect();
        const problems: string[] = [];
        for (const child of [...el.children] as HTMLElement[]) {
          const r = child.getBoundingClientRect();
          if (child.hasAttribute("data-marks")) {
            if (r.left < plate.left - 1 || r.right > plate.right + 1 || r.bottom > plate.bottom + 5 || r.top < plate.top) problems.push("chip row outside its zone");
            continue;
          }
          if (child.classList.contains("sr-only")) continue;
          if (r.left < plate.left - 1 || r.right > plate.right + 1 || r.top < plate.top - 1 || r.bottom > plate.bottom + 1) problems.push(`${child.tagName.toLowerCase()} outside the plate`);
        }
        for (const text of el.querySelectorAll<HTMLElement>("[data-seat-name], [data-score]")) {
          const r = text.getBoundingClientRect();
          if (r.left < plate.left - 1 || r.right > plate.right + 1 || r.bottom > plate.bottom + 1) problems.push("name or score outside the plate");
        }
        return problems;
      });
      expect(clipped, "plate content is clipped").toEqual([]);
      const b = (await seat.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(b.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 1);
      const tile = (await seat.locator("[data-avatar]").boundingBox())!;
      expect(tile.x, "avatar tile outside plate").toBeGreaterThanOrEqual(b.x - 0.5);
      expect(tile.y, "avatar tile outside plate").toBeGreaterThanOrEqual(b.y - 0.5);
      expect(tile.x + tile.width, "avatar tile outside plate").toBeLessThanOrEqual(b.x + b.width + 0.5);
      expect(tile.y + tile.height, "avatar tile outside plate").toBeLessThanOrEqual(b.y + b.height + 0.5);
      // #196: the compact plate keeps its 32 px framed tile.
      expect(tile.width, "compact avatar tile width").toBeCloseTo(32, 0);
      expect(tile.height, "compact avatar tile height").toBeCloseTo(32, 0);
      for (const q of rects) expect(b.x < q.x + q.width - 0.5 && q.x < b.x + b.width - 0.5 && b.y < q.y + q.height - 0.5 && q.y < b.y + b.height - 0.5, "plates overlap").toBe(false);
      rects.push(b);
    }
    await scan(page, `${count} compact seats on the table`);
  };
  for (const name of names.slice(0, 5)) {
    await joinByCode(await device(), game.code, name);
    joined.push(name);
  }
  await check(6);
  for (const name of names.slice(5)) {
    await joinByCode(await device(), game.code, name);
    joined.push(name);
  }
  await check(10);
});

// G2 and G3 (#190; LLD 7 sections 7.1a, 9.1, 10.1 and 11.3): the felt green card at 390x844 uses proportionate density
// radii and wraps its text with nothing clipped in either density. The screen's accessible copy is the #205 green line, one
// compact "Green: {text}" line in full contrast. Screenshots are attached for the slice-gate human eye check; there is no
// pixel-diff gate. `scan()` runs axe in light and dark on the whole scene.
const FELT_GREEN = "[data-felt-green]";
const SCREEN_GREEN = "[data-screen] [data-green-line]";

// #225 (W1, W2): every line break of the felt green phrase is at whitespace or after a hyphen, never inside a word, and the
// text stays unclipped. The live span is read as rendered; each sample then replaces its text, sized by the same helper.
const longestWord = (phrase: string): number => Math.max(...phrase.split(/[\s]+/).flatMap((w) => w.split(/(?<=-)/)).map((w) => w.length));
const longestPhrase = (pack: readonly string[]): string => [...pack].sort((a, b) => longestWord(b) - longestWord(a))[0]!;
const GREEN_SAMPLES = ["Surprisingly kinky", longestPhrase(FAMILY_GREEN), longestPhrase(ADULT_GREEN)];

async function assertNoMidWordBreaks(page: Page, density: "full" | "compact", label: string): Promise<void> {
  const rows = await page.evaluate(({ samples, sizes }) => {
    const card = document.querySelector<HTMLElement>("[data-felt-green]")!;
    const span = card.querySelector<HTMLElement>("span")!;
    const lines = (): { lines: string[]; fits: boolean; font: number } => {
      const node = span.firstChild as Text;
      const range = document.createRange();
      const out: string[] = [];
      let line = "";
      let top: number | null = null;
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        if (rect === undefined) { line += node.data[i]; continue; }
        if (top !== null && Math.abs(rect.top - top) > 2) { out.push(line); line = ""; }
        top = rect.top;
        line += node.data[i];
      }
      out.push(line);
      return { lines: out, fits: span.scrollWidth <= span.clientWidth && card.scrollHeight <= card.clientHeight && card.scrollWidth <= card.clientWidth, font: parseFloat(getComputedStyle(span).fontSize) };
    };
    const result = [{ phrase: span.textContent ?? "", ...lines(), lang: span.closest<HTMLElement>("[lang]")?.lang ?? "", hyphens: getComputedStyle(span).hyphens }];
    const original = span.textContent ?? "";
    for (const [i, phrase] of samples.entries()) {
      span.textContent = phrase;
      span.style.fontSize = `${sizes[i]}px`;
      result.push({ phrase, ...lines(), lang: span.closest<HTMLElement>("[lang]")?.lang ?? "", hyphens: getComputedStyle(span).hyphens });
    }
    span.textContent = original;
    return result;
  }, { samples: GREEN_SAMPLES, sizes: GREEN_SAMPLES.map((phrase) => feltGreenFontPx(phrase, density)) });
  for (const row of rows) {
    // A break is mid-word when a line does not end at whitespace or a hyphen and the phrase continues.
    const wholeWords = row.lines.every((line, i) => i === row.lines.length - 1 || /[\s-]$/.test(line) || row.phrase[row.lines.slice(0, i + 1).join("").length] === " ");
    expect(wholeWords, `${label} "${row.phrase}" breaks only at whitespace or a hyphen: ${JSON.stringify(row.lines)}`).toBe(true);
    expect(row.fits, `${label} "${row.phrase}" unclipped`).toBe(true);
    expect(row.font, `${label} "${row.phrase}" font between 8 and 11 px`).toBeGreaterThanOrEqual(8);
    expect(row.font).toBeLessThanOrEqual(11);
    expect(row.lang, `${label} lang`).toBe("en");
    expect(row.hyphens, `${label} hyphens`).toBe("auto");
  }
}

async function assertFeltGreenAt390x844(page: Page, testInfo: TestInfo, density: "full" | "compact", label: string): Promise<void> {
  const felt = page.locator(FELT_GREEN);
  await expect(felt).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(SCREEN_GREEN)).toBeVisible();
  // Settled: the green flip and deal flights have finished and removed their motion-layer nodes.
  await expect.poll(async () => page.locator("[data-motion-layer] > *").count(), { timeout: 10_000 }).toBe(0);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const read = await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>("[data-felt-green]");
    const span = card?.querySelector<HTMLElement>("span") ?? null;
    const screen = document.querySelector<HTMLElement>("[data-screen] [data-green-line]");
    if (card === null || span === null || screen === null) return null;
    const style = getComputedStyle(card);
    const textStyle = getComputedStyle(span);
    const screenStyle = getComputedStyle(screen);
    const rect = card.getBoundingClientRect();
    return {
      text: span.textContent ?? "",
      screenText: screen.textContent ?? "",
      wrap: textStyle.overflowWrap,
      radii: { topLeft: style.borderTopLeftRadius, topRight: style.borderTopRightRadius, bottomLeft: style.borderBottomLeftRadius, bottomRight: style.borderBottomRightRadius },
      box: { width: rect.width, height: rect.height },
      clip: {
        card: { scrollWidth: card.scrollWidth, clientWidth: card.clientWidth, scrollHeight: card.scrollHeight, clientHeight: card.clientHeight },
        span: { scrollWidth: span.scrollWidth, clientWidth: span.clientWidth, scrollHeight: span.scrollHeight, clientHeight: span.clientHeight },
      },
      screen: {
        tag: screen.tagName, color: screenStyle.color, fg: getComputedStyle(document.documentElement).getPropertyValue("--color-fg").trim(),
        height: screen.getBoundingClientRect().height, lineHeight: parseFloat(screenStyle.lineHeight), overflow: screenStyle.textOverflow, whiteSpace: screenStyle.whiteSpace,
        banner: document.querySelectorAll("[data-screen] section[aria-label='Green card'], [data-screen] [data-card][data-kind='green']").length,
      },
    };
  });
  expect(read, `${label} green card present`).not.toBeNull();
  const r = read!;
  const expected = density === "full" ? FELT_GREEN_RADIUS.full : FELT_GREEN_RADIUS.compact;
  const box = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
  expect(r.text.trim().length, `${label} green text`).toBeGreaterThan(0);
  expect(r.box.width, `${label} card width`).toBeCloseTo(box.w, 0);
  expect(r.box.height, `${label} card height`).toBeCloseTo(box.h, 0);
  expect(r.radii, `${label} computed radii`).toEqual({
    topLeft: `${expected.top}px`, topRight: `${expected.top}px`,
    bottomLeft: `${expected.bottom}px`, bottomRight: `${expected.bottom}px`,
  });
  expect(parseFloat(r.radii.topLeft), `${label} top radius proportionate`).toBeLessThanOrEqual(0.2 * r.box.width);
  expect(parseFloat(r.radii.topLeft), `${label} not the old fixed 26 px`).not.toBe(26);
  expect(parseFloat(r.radii.topLeft)).toBeGreaterThan(parseFloat(r.radii.bottomLeft));
  expect(r.wrap, `${label} overflow-wrap`).toBe("anywhere");
  await assertNoMidWordBreaks(page, density, label);
  expect(r.clip.card.scrollWidth, `${label} card width clip`).toBeLessThanOrEqual(r.clip.card.clientWidth);
  expect(r.clip.card.scrollHeight, `${label} card height clip`).toBeLessThanOrEqual(r.clip.card.clientHeight);
  expect(r.clip.span.scrollWidth, `${label} span width clip`).toBeLessThanOrEqual(r.clip.span.clientWidth);
  expect(r.clip.span.scrollHeight, `${label} span height clip`).toBeLessThanOrEqual(r.clip.span.clientHeight);
  // #205 B: the screen's accessible copy is one compact line, "Green: {text}", whole and in full contrast; no card banner.
  const phrase = r.text.trim();
  expect(r.screen.tag, `${label} green line element`).toBe("P");
  expect(r.screenText.trim(), `${label} green line full text`).toBe(`Green: ${phrase}`);
  expect(r.screen.height, `${label} green line is one line for a short phrase`).toBeLessThanOrEqual(r.screen.lineHeight + 0.5);
  expect(r.screen.overflow, `${label} green line has no ellipsis`).not.toBe("ellipsis");
  expect(r.screen.whiteSpace, `${label} green line wraps`).not.toBe("nowrap");
  expect(r.screen.banner, `${label} no green card banner`).toBe(0);
  const fgProbe = await page.evaluate((fg) => {
    const probe = document.createElement("p");
    probe.style.color = fg;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, r.screen.fg);
  expect(r.screen.color, `${label} green line in full contrast (text-fg)`).toBe(fgProbe);
  // Screenshots for the slice-gate human eye check (LLD 7 section 11.3, ruling Q4a): 390×844 viewport screenshot (not full page) and card close-up.
  const pageShot = testInfo.outputPath(`felt-green-${label}-390x844.png`);
  await page.screenshot({ path: pageShot });
  await testInfo.attach(`felt green ${label} at 390x844`, { path: pageShot, contentType: "image/png" });
  const cardShot = testInfo.outputPath(`felt-green-${label}-card.png`);
  await page.locator("[data-area='green']").screenshot({ path: cardShot });
  await testInfo.attach(`felt green card ${label} close-up`, { path: cardShot, contentType: "image/png" });
  await scan(page, `felt green card ${label}`);
}

test("G2/G3 felt green card at 390x844 N=4: radii, unclipped text, the one-line green copy, screenshots and axe", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee"];
  const others: Page[] = [];
  for (const name of names) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  await expectPlayers(page, ["Maya", ...names]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ...others]) await writeCards(p);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertFeltGreenAt390x844(page, testInfo, "full", "N4");
});

// #192/#227: the over base on a real browser is the single-layer result scene in one centred max-w-xl column beside Over's
// main (no felt/seats, no `.tbl` table box, no raw Card), ended note, aria-hidden pixel podium, accessible ranked list,
// no horizontal overflow and axe in both schemes (the FINISHED path with the styled panels and mini cards is covered by the
// #227 case below; this ENDED case needs no judged round).
type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type OverMeasure = {
  vw: number;
  scrollWidth: number;
  result: Box;
  main: Box;
  header: Box;
  podium: Box;
  winning: Box;
  standings: Box;
  stepHeights: { gold: number; silver: number; bronze: number };
  winner: { text: string; weight: number };
  bars: Array<{ score: number; ratio: number }>;
  cards: Array<{
    kind: string; text: string; left: number; right: number; top: number; bottom: number;
    scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number; lineBoxes: number;
    className: string; overflowWrap: string; hyphens: string; overflow: string; minHeight: string; resultHook: boolean;
  }>;
  winningText: string;
  arrow: string | null;
  ownerText: string | null;
  panelOverflow: string[];
  resultHeadings: number;
  resultRegions: number;
  routeRegions: number;
  firstHeading: string;
  history: Box | null;
  seat: Box | null;
  home: Box | null;
  homeName: string | null;
  homeHref: string | null;
  homeText: string;
  homeSvgHidden: boolean;
  homeHousePath: boolean;
};

async function readOverLayout(page: Page): Promise<OverMeasure> {
  return page.evaluate(() => {
    const box = (el: Element | null): Box => {
      if (el === null) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const result = document.querySelector<HTMLElement>('[data-result-scene][data-phase="finished"]') ?? document.querySelector<HTMLElement>("[data-result-scene]");
    const main = document.querySelector<HTMLElement>('main[data-screen="over"]');
    const header = document.querySelector<HTMLElement>("[data-scene-header]");
    const podiumEl = result?.querySelector<HTMLElement>("[data-result-podium]") ?? null;
    const winningEl = result?.querySelector<HTMLElement>("[data-result-winning]") ?? null;
    const standingsEl = result?.querySelector<HTMLElement>("[data-result-standings]") ?? null;
    const stepHeight = (medal: string) => result?.querySelector<HTMLElement>(`[data-result-step='${medal}'] [data-result-step-slot]`)?.getBoundingClientRect().height ?? 0;
    const winnerEl = result?.querySelector<HTMLElement>("[data-result-winner]") ?? null;
    const bars = [...(result?.querySelectorAll<HTMLElement>("[data-result-row]") ?? [])].map((row) => {
      const score = Number.parseInt(/\d+/.exec(row.querySelector("[data-score]")?.textContent ?? "")?.[0] ?? "0", 10);
      const bar = row.querySelector<HTMLElement>("[data-result-bar]");
      const track = bar?.parentElement ?? null;
      if (bar === null || track === null) return { score, ratio: -1 };
      const ratio = track.getBoundingClientRect().width > 0 ? bar.getBoundingClientRect().width / track.getBoundingClientRect().width : 0;
      return { score, ratio };
    });
    const cardHost = winningEl ?? result;
    const cards = [...(cardHost?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].map((el) => {
      const b = box(el);
      const cs = getComputedStyle(el);
      const textSpan = el.querySelector<HTMLElement>("[data-card-text]");
      return {
        kind: el.getAttribute("data-kind") ?? "", text: el.textContent ?? "",
        left: b.left, right: b.right, top: b.top, bottom: b.bottom,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
        lineBoxes: textSpan?.getClientRects().length ?? 0,
        className: el.className, overflowWrap: cs.overflowWrap, hyphens: cs.hyphens, overflow: cs.overflow, minHeight: cs.minHeight,
        resultHook: el.hasAttribute("data-result-card"),
      };
    });
    const panelOverflow: string[] = [];
    const panels: Array<[string, HTMLElement | null]> = [["result", result], ["podium", podiumEl], ["winning", winningEl], ["standings", standingsEl], ["main", main], ["header", header]];
    for (const [name, el] of panels) {
      if (el === null) continue;
      if (el.scrollWidth > el.clientWidth + 1) panelOverflow.push(`${name} scrollWidth ${el.scrollWidth} > ${el.clientWidth}`);
      const b = box(el);
      if (b.left < -1 || b.right > window.innerWidth + 1) panelOverflow.push(`${name} outside viewport ${b.left.toFixed(1)}..${b.right.toFixed(1)}`);
    }
    if (winningEl === null) panelOverflow.push("missing data-result-winning panel");
    if (standingsEl === null) panelOverflow.push("missing data-result-standings panel");
    const arrow = winningEl?.querySelector<HTMLElement>("[aria-hidden='true']");
    const homeEl = document.querySelector<HTMLElement>('main[data-screen="over"] a[data-over-home]');
    return {
      vw: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      result: box(result), main: box(main), header: box(header), podium: box(podiumEl), winning: box(winningEl), standings: box(standingsEl),
      stepHeights: { gold: stepHeight("gold"), silver: stepHeight("silver"), bronze: stepHeight("bronze") },
      winner: { text: winnerEl?.textContent ?? "", weight: winnerEl ? Number.parseFloat(getComputedStyle(winnerEl).fontWeight) : 0 },
      bars, cards,
      winningText: winningEl?.textContent ?? "",
      arrow: arrow?.textContent ?? null,
      ownerText: winningEl?.querySelector("[data-winner-owner]")?.textContent ?? null,
      panelOverflow,
      resultHeadings: result?.querySelectorAll("h1, h2, h3, h4, h5, h6").length ?? 0,
      resultRegions: result?.querySelectorAll("[aria-live], [role='status'], [role='alert'], [role='log']").length ?? 0,
      routeRegions: document.querySelectorAll("div[aria-live='polite'].sr-only").length,
      firstHeading: document.querySelector("h1, h2, h3, h4, h5, h6")?.textContent ?? "",
      history: document.querySelector('main[data-screen="over"] a[href$="/history"]') ? box(document.querySelector('main[data-screen="over"] a[href$="/history"]')) : null,
      seat: document.querySelector("a[data-scene-seat]") ? box(document.querySelector("a[data-scene-seat]")) : null,
      home: homeEl ? box(homeEl) : null,
      homeName: homeEl ? (homeEl.getAttribute("aria-label") ?? homeEl.textContent ?? "").trim() || null : null,
      homeHref: homeEl?.getAttribute("href") ?? null,
      homeText: homeEl?.textContent ?? "",
      homeSvgHidden: homeEl?.querySelector("svg")?.getAttribute("aria-hidden") === "true",
      homeHousePath: (homeEl?.querySelectorAll("svg path").length ?? 0) > 0,
    };
  });
}

/** #227: the over FINISHED layout predicate; shared by the real page and the planted old-layout/raw-Card controls. */
function overProblems(m: OverMeasure): string[] {
  const p: string[] = [];
  if (m.scrollWidth > m.vw) p.push("sideways page scroll");
  const sameColumn = (a: Box, b: Box) => Math.abs(a.left - b.left) <= 1 && Math.abs(a.width - b.width) <= 1;
  if (!(sameColumn(m.result, m.main) && sameColumn(m.header, m.result))) p.push("result and Over not in one shared column");
  if (m.result.width > 577) p.push(`column ${m.result.width} wider than max-w-xl`);
  if (Math.abs(m.result.left + m.result.width / 2 - m.vw / 2) > 1.5) p.push("column not centred");
  if (!(m.podium.bottom <= m.winning.top + 1.5 && m.winning.bottom <= m.standings.top + 1.5 && m.standings.bottom <= m.main.top + 1.5)) p.push("panel order or split layout");
  if (!(m.stepHeights.gold > m.stepHeights.silver && m.stepHeights.silver > m.stepHeights.bronze)) p.push("podium heights not gold > silver > bronze");
  if (Math.abs(m.stepHeights.gold - 90) > 1 || Math.abs(m.stepHeights.silver - 66) > 1 || Math.abs(m.stepHeights.bronze - 48) > 1) p.push("podium exact heights");
  if (!/^Winner: /.test(m.winner.text) || m.winner.weight < 600) p.push("winner line styling");
  const top = Math.max(0, ...m.bars.map((b) => b.score));
  for (const b of m.bars) {
    const expected = top > 0 ? b.score / top : 0;
    if (Math.abs(b.ratio - expected) > 0.02) p.push(`bar width ${b.ratio} for score ${b.score}/${top}`);
  }
  if (m.cards.length !== 2) p.push(`mini card count ${m.cards.length}`);
  const kinds = m.cards.map((c) => c.kind).sort().join(",");
  if (kinds !== "green,red") p.push("missing green->red mini cards");
  if (!m.cards.some((c) => c.kind === "red" && c.resultHook)) p.push("data-result-card missing on red mini card");
  if (!/Winning card · round \d+/.test(m.winningText)) p.push("winning round label");
  if (m.arrow !== "→") p.push("green->red arrow");
  if (!/^Winning card by /.test(m.ownerText ?? "")) p.push("winner owner line");
  for (const c of m.cards) {
    if (c.left < m.winning.left - 1 || c.right > m.winning.right + 1 || c.top < m.winning.top - 1 || c.bottom > m.winning.bottom + 1) p.push(`mini card outside panel (${c.kind})`);
    if (c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1) p.push(`mini card clipped (${c.kind})`);
    if (c.overflow === "hidden") p.push(`mini card overflow hidden (${c.kind})`);
    if (c.overflowWrap !== "anywhere" || c.hyphens !== "auto") p.push(`mini card wrap (${c.kind})`);
    if (!c.text.trim()) p.push(`mini card text missing (${c.kind})`);
    if (c.className.includes("min-h-[88px]") || c.minHeight === "88px") p.push(`raw full-size card (${c.kind})`);
  }
  p.push(...m.panelOverflow);
  if (m.resultHeadings !== 0) p.push("heading inside ResultScene");
  if (m.resultRegions !== 0) p.push("live region inside ResultScene");
  if (m.routeRegions !== 1) p.push(`route live regions ${m.routeRegions}`);
  if (m.firstHeading !== "Final results") p.push("heading order");
  for (const [name, b] of [["History", m.history], ["My seat", m.seat]] as const) {
    if (b === null || b.width < 44 || b.height < 44) p.push(`${name} under 44x44`);
  }
  if (m.home === null) p.push("missing Home link");
  else if (m.home.width < 44 || m.home.height < 44) p.push("Home under 44x44");
  if (m.homeName !== "Home") p.push("Home accessible name");
  if (m.homeHref !== "/") p.push("Home href");
  if (m.homeText !== "") p.push("Home visible text");
  if (!m.homeSvgHidden || !m.homeHousePath) p.push("Home decorative icon");
  if (m.home !== null && m.history !== null) {
    const verticalOverlap = Math.min(m.home.bottom, m.history.bottom) - Math.max(m.home.top, m.history.top);
    if (verticalOverlap < 1) p.push("Home not on History row");
    const gap = Math.max(m.history.left - m.home.right, m.home.left - m.history.right);
    if (gap < 7.5) p.push("Home-History gap under 8 px");
  }
  return p;
}

test("over result scene fits at 390x844 and passes axe in both schemes (#192, #227)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the observed seat to 390x844");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const others: Page[] = [];
  for (const name of ["Ana", "Sam"]) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  await expectPlayers(page, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator('[data-screen="write"]')).toBeVisible({ timeout: 30_000 });
  await openHostConsole(page);
  await page.getByRole("button", { name: "End game" }).click();
  await page.getByRole("dialog", { name: "End this game?" }).getByRole("button", { name: "End game" }).click();
  const ana = others[0]!;
  await ana.setViewportSize({ width: 390, height: 844 });
  await expect(ana.locator('[data-screen="over"]')).toBeVisible({ timeout: 30_000 });
  const result = ana.locator('[data-result-scene][data-phase="ended"]');
  await expect(result).toBeVisible();
  await expect(result).toContainText("The host ended this game");
  await expect(result).not.toContainText("Winner:");
  await expect(result.locator("[data-result-card], [data-winner-owner], [data-card], [data-result-winning]")).toHaveCount(0);
  await expect(ana.locator("[data-felt], [data-seat-list]")).toHaveCount(0);
  expect(await ana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll on the over result").toBe(true);
  await expect(result.locator("[data-result-podium]")).toHaveAttribute("aria-hidden", "true");
  await expect(result.locator("[data-result-podium] [data-result-step]")).toHaveCount(3);
  await expect(result.getByRole("list", { name: "Final standings" })).toBeVisible();
  await expect(result.locator("[data-result-row] [data-score]")).toHaveCount(3);
  await expect(result.locator("[data-result-standings]")).toContainText(/\d+ rounds? played/);
  // #227: the result section is no longer the 360 px `.tbl` cell; it and Over's main share one full 390 px column with 16 px padding.
  const [resultBox, mainBox, padding] = await ana.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-result-scene][data-phase="ended"]')!;
    const m = document.querySelector<HTMLElement>('main[data-screen="over"]')!;
    const rb = r.getBoundingClientRect();
    const mb = m.getBoundingClientRect();
    const cs = getComputedStyle(r);
    return [{ x: rb.x, width: rb.width }, { x: mb.x, width: mb.width }, { left: cs.paddingLeft, right: cs.paddingRight }];
  });
  expect(await result.evaluate((el) => el.classList.contains("tbl")), "result is not the `.tbl` box").toBe(false);
  expect(Math.abs(resultBox.x - mainBox.x), "result and Over share a column").toBeLessThanOrEqual(1);
  expect(Math.abs(resultBox.width - mainBox.width), "result and Over share a width").toBeLessThanOrEqual(1);
  expect(Math.abs(resultBox.width - 390), `over column width ${resultBox.width}`).toBeLessThanOrEqual(1);
  expect(padding).toEqual({ left: "16px", right: "16px" });
  await expect(ana.locator("[data-standings-hud]")).toBeVisible();
  const bandLeft = await ana.evaluate(() => document.querySelector<HTMLElement>("[data-standings]")?.getBoundingClientRect().left ?? null);
  expect(bandLeft, "over standings band").not.toBeNull();
  expect(bandLeft!, "over standings band left gutter").toBeGreaterThanOrEqual(8);
  await scan(ana, "over result scene 390x844");
  const shot = testInfo.outputPath("over-result-390x844.png");
  await ana.screenshot({ path: shot });
  await testInfo.attach("over result scene at 390x844", { path: shot, contentType: "image/png" });
  // #254: the terminal Over screen keeps a 44 px Home icon link beside History; activating it opens the Home screen.
  const home = ana.getByRole("link", { name: "Home" });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/");
  await expect(home.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(home).toHaveText("");
  const homeBox = (await home.boundingBox())!;
  expect(homeBox.width, "Home width").toBeGreaterThanOrEqual(44);
  expect(homeBox.height, "Home height").toBeGreaterThanOrEqual(44);
  await home.click();
  await expect.poll(() => new URL(ana.url()).pathname).toBe("/");
  await expect(ana.locator('[data-screen="home"]')).toBeVisible();
  await expect(ana.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
});

// #227 (LLD 7 sections 7.1a Scene over, 7.2 Over, 11.2 and 11.3): the FINISHED over page at 390x844 and 1280x800 in light
// and dark: ResultScene and Over in one centred max-w-xl column, podium wrap -> winning-card panel -> standings panel with
// rounds played -> Over sections, no overflow, gold > silver > bronze heights, proportional bars, wrapped mini cards,
// 44 px History/My seat targets, no new heading/live region, axe green, screenshots attached, and planted old-layout/raw-Card
// controls failing the same predicate.
test("#227 styled over FINISHED layout at 390x844 and 1280x800 light and dark", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test sets both explicit viewports itself");
  test.setTimeout(300_000);
  const pages: Page[] = [page];
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam] = [await device(), await device()];
  pages.push(ana, sam);
  await joinByCode(ana, game.code, "Ana");
  await joinByCode(sam, game.code, "Sam");
  await expectPlayers(page, ["Maya", "Ana", "Sam"]);
  for (const p of pages) await p.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  const over = async (p: Page): Promise<boolean> => {
    await p.locator('[data-screen="loading"]').waitFor({ state: "hidden", timeout: 10_000 }).catch(() => undefined);
    return p.locator('[data-screen="over"]').isVisible().catch(() => false);
  };
  for (let round = 1; round <= 6; round++) {
    if (await over(ana)) break;
    for (const p of pages) await dismissResult(p);
    const liveScreens = ["hand", "judgeReveal", "judgeWait", "judgingWait", "submitted", "over"];
    for (const p of pages) {
      await expect
        .poll(async () => {
          for (const name of liveScreens) if (await p.locator(`[data-screen="${name}"]`).isVisible().catch(() => false)) return true;
          return false;
        }, { timeout: 30_000 })
        .toBe(true);
      if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
      await p.locator('[data-screen="hand"] [role="radio"]').first().click();
      await p.getByRole("button", { name: /^Play "/ }).click();
      await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    }
    let judge: Page | undefined;
    await expect
      .poll(async () => {
        for (const p of pages) if (await p.locator('[data-screen="judgeReveal"]').isVisible().catch(() => false)) return (judge = p), true;
        return false;
      }, { timeout: 30_000 })
      .toBe(true);
    await dismissResult(judge!);
    const card = judge!.locator('[data-screen="judgeReveal"] [role="radio"]').first();
    await expect(card).toBeEnabled({ timeout: 30_000 });
    await card.click();
    const pick = judge!.getByRole("button", { name: /^Pick "/ });
    await expect(pick).toBeEnabled({ timeout: 30_000 });
    await pick.click();
    await expect(judge!.locator('[data-screen="judgeReveal"]')).toHaveCount(0, { timeout: 30_000 });
  }
  await expect(ana.locator('[data-screen="over"]')).toBeVisible({ timeout: 30_000 });
  const result = ana.locator('[data-result-scene][data-phase="finished"]');
  await expect(result).toBeVisible();
  await expect(result.locator("[data-result-card]")).toBeVisible();
  await expect(result.locator("[data-winner-owner]")).toContainText(/^Winning card by /);
  await expect(ana.locator("[data-felt], [data-seat-list]")).toHaveCount(0);
  const sizes = [{ width: 390, height: 844 }, { width: 1280, height: 800 }] as const;
  for (const size of sizes) {
    await ana.setViewportSize(size);
    for (const scheme of ["light", "dark"] as const) {
      await ana.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      const measure = await readOverLayout(ana);
      expect(overProblems(measure), `over FINISHED ${size.width}x${size.height} ${scheme}`).toEqual([]);
      const shot = testInfo.outputPath(`over-finished-${scheme}-${size.width}x${size.height}.png`);
      await ana.screenshot({ path: shot });
      await testInfo.attach(`over FINISHED ${scheme} ${size.width}x${size.height}`, { path: shot, contentType: "image/png" });
    }
    await scan(ana, `#227 over FINISHED ${size.width}x${size.height}`);
    await expect
      .poll(() => ana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), { timeout: 5_000 })
      .toBe(true);
  }
  // #227 review: inject the 80-code-point worst case into the mini green and red cards in the real browser and require them
  // to fit the winning panel and wrap (multiple line boxes, no clip/overflow) at both viewports and both schemes.
  const LONG_GREEN = "G".repeat(80);
  const LONG_RED = "W".repeat(80);
  await ana.evaluate(({ green, red }) => {
    const cards = [...document.querySelectorAll<HTMLElement>("[data-result-winning] [data-card]")];
    const set = (kind: string, value: string) => {
      const card = cards.find((c) => c.getAttribute("data-kind") === kind);
      const span = card?.querySelector<HTMLElement>("[data-card-text]");
      if (!span) throw new Error(`mini ${kind} card text span missing`);
      span.textContent = value;
    };
    set("green", green);
    set("red", red);
    document.documentElement.dataset["theme"] = "light";
  }, { green: LONG_GREEN, red: LONG_RED });
  for (const size of sizes) {
    await ana.setViewportSize(size);
    for (const scheme of ["light", "dark"] as const) {
      await ana.evaluate((theme) => {
        document.documentElement.dataset["theme"] = theme;
      }, scheme);
      await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      const measure = await readOverLayout(ana);
      expect(overProblems(measure), `80-code-point mini cards ${size.width}x${size.height} ${scheme}`).toEqual([]);
      expect(measure.cards.map((c) => c.text), `mini card texts ${size.width}x${size.height} ${scheme}`).toEqual([LONG_GREEN, LONG_RED]);
      for (const card of measure.cards) {
        expect([...card.text].length, `${card.kind} text length`).toBe(80);
        expect(card.scrollWidth, `${card.kind} horizontal clip`).toBeLessThanOrEqual(card.clientWidth + 1);
        expect(card.scrollHeight, `${card.kind} vertical clip`).toBeLessThanOrEqual(card.clientHeight + 1);
        expect(card.lineBoxes, `${card.kind} wraps to multiple line boxes`).toBeGreaterThan(1);
      }
    }
  }
  // Planted old-layout control: put ResultScene back beside the screen in a 360 px side column; the same predicate fails.
  await ana.setViewportSize({ width: 390, height: 844 });
  await ana.evaluate(() => {
    document.documentElement.dataset["theme"] = "light";
    const root = document.querySelector<HTMLElement>("[data-table-scene]")!;
    const result = document.querySelector<HTMLElement>('[data-result-scene][data-phase="finished"]')!;
    const header = document.querySelector<HTMLElement>("[data-scene-header]")!;
    const wrap = document.querySelector<HTMLElement>("[data-screen-wrap]")!;
    root.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) 360px;max-width:none;";
    header.style.cssText = "grid-column:1 / -1;grid-row:1;";
    result.style.cssText = "grid-column:2;grid-row:2;width:360px;padding:0;";
    wrap.style.cssText = "grid-column:1;grid-row:2;";
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual(expect.arrayContaining(["result and Over not in one shared column", "panel order or split layout"]));
  // Planted raw Card control: append a full-size confirmation Card in the winning panel; the same predicate fails.
  await ana.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-table-scene]")!;
    const result = document.querySelector<HTMLElement>('[data-result-scene][data-phase="finished"]')!;
    const header = document.querySelector<HTMLElement>("[data-scene-header]")!;
    const wrap = document.querySelector<HTMLElement>("[data-screen-wrap]")!;
    for (const el of [root, result, header, wrap]) el.style.cssText = "";
    const raw = document.createElement("div");
    raw.setAttribute("data-card", "");
    raw.setAttribute("data-kind", "red");
    raw.setAttribute("data-planted", "");
    raw.className = "min-h-[88px] p-4";
    raw.textContent = "raw";
    document.querySelector("[data-result-winning]")!.appendChild(raw);
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const plantedRaw = overProblems(await readOverLayout(ana));
  expect(plantedRaw).toEqual(expect.arrayContaining(["mini card count 3", "raw full-size card (red)"]));
  await ana.evaluate(() => {
    document.querySelector("[data-planted]")?.remove();
    delete document.documentElement.dataset["theme"];
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual([]);
  // #254 planted Home control: strip the accessible name and shrink the box below 44 px; the same predicate fails both.
  await ana.evaluate(() => {
    const home = document.querySelector<HTMLElement>('main[data-screen="over"] [data-over-home]')!;
    home.removeAttribute("aria-label");
    home.style.width = "30px";
    home.style.height = "30px";
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual(expect.arrayContaining(["Home under 44x44", "Home accessible name"]));
  await ana.evaluate(() => {
    const home = document.querySelector<HTMLElement>('main[data-screen="over"] [data-over-home]')!;
    home.setAttribute("aria-label", "Home");
    home.style.width = "";
    home.style.height = "";
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual([]);
  // #254 planted position control: move Home off History's row and close the gap; the positional checks fail for both reasons.
  await ana.evaluate(() => {
    const home = document.querySelector<HTMLElement>('main[data-screen="over"] [data-over-home]')!;
    home.style.transform = "translateY(60px)";
    home.style.marginRight = "-8px";
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual(expect.arrayContaining(["Home not on History row", "Home-History gap under 8 px"]));
  await ana.evaluate(() => {
    const home = document.querySelector<HTMLElement>('main[data-screen="over"] [data-over-home]')!;
    home.style.transform = "";
    home.style.marginRight = "";
  });
  await ana.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(overProblems(await readOverLayout(ana))).toEqual([]);
  // #254: activation is checked once here at 390x844 light (layout, name, size and href above cover both viewports and schemes).
  const home = ana.getByRole("link", { name: "Home" });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/");
  const homeBox = (await home.boundingBox())!;
  expect(homeBox.width, "Home width").toBeGreaterThanOrEqual(44);
  expect(homeBox.height, "Home height").toBeGreaterThanOrEqual(44);
  await home.click();
  await expect.poll(() => new URL(ana.url()).pathname).toBe("/");
  await expect(ana.locator('[data-screen="home"]')).toBeVisible();
  await expect(ana.getByRole("heading", { name: "Deep Cuts" })).toBeVisible();
});

test("G2/G3 felt green card at 390x844 N=10 compact: radii, unclipped text, the one-line green copy, screenshots and axe", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"];
  const others: Page[] = [];
  for (const name of names) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  await expectPlayers(page, ["Maya", ...names]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of [page, ...others]) await writeCards(p);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertFeltGreenAt390x844(page, testInfo, "compact", "N10");
});

// #231 (LLD 7 sections 7.1a, 9.1, 11.2 and 11.3): the felt green card carries the 3 px dark card-edge token in both densities,
// and the decorative face-down deck [data-area="deck"] sits beside it inside the table box, clear of every seat and the pool.
// Computed edge checks and real bounding boxes in light and dark at 390x844 for N=4 and N=6, with viewport and close-up
// screenshots attached for the eye check (no pixel-diff gate) and axe in both schemes.
test("#231 felt green card edge and face-down deck at 390x844 N=4 and N=6 in light and dark", async ({ device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  const TOKENS = { light: { hex: "#1a1a1a", rgb: "rgb(26, 26, 26)" }, dark: { hex: "#050505", rgb: "rgb(5, 5, 5)" } } as const;
  const overlaps = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
    a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  for (const n of [4, 6]) {
    const host = await device();
    const { players } = await reachHand(host, device, n);
    const p = players[0]!;
    await expect(p.locator(FELT_GREEN)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => p.locator("[data-motion-layer] > *").count(), { timeout: 10_000 }).toBe(0);
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    for (const scheme of ["light", "dark"] as const) {
      await p.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
      const read = await p.evaluate(() => {
        const card = document.querySelector<HTMLElement>("[data-felt-green]");
        const deck = document.querySelector<HTMLElement>("[data-area='deck']");
        const felt = document.querySelector<HTMLElement>("[data-felt]");
        const pool = document.querySelector<HTMLElement>("[data-area='pool']");
        const seats = [...document.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li")];
        const box = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const style = card === null ? null : getComputedStyle(card);
        const rootStyle = getComputedStyle(document.documentElement);
        const tokenHex = rootStyle.getPropertyValue("--color-card-edge").trim();
        const probe = document.createElement("span");
        probe.style.borderColor = tokenHex;
        document.body.append(probe);
        const tokenRgb = getComputedStyle(probe).borderTopColor;
        probe.remove();
        const focusable = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
        const table = [document.querySelector("[data-felt]"), document.querySelector("ol[aria-label='Seats at the table']")];
        return {
          edge: style === null ? null : { width: style.borderTopWidth, style: style.borderTopStyle, color: style.borderTopColor, tokenHex, tokenRgb },
          deck: box(deck),
          deckAriaHidden: deck?.getAttribute("aria-hidden") ?? null,
          deckText: deck?.textContent ?? null,
          deckFocusable: deck === null ? -1 : deck.querySelectorAll(focusable).length,
          deckParents: deck?.closest("[aria-hidden='true']") !== null,
          felt: box(felt),
          pool: box(pool),
          seats: seats.map((s) => box(s)!),
          tableFocusable: table.reduce((count, el) => count + (el === null ? 0 : el.querySelectorAll(focusable).length), 0),
        };
      });
      expect(read.edge, `N=${n} ${scheme} felt green edge`).not.toBeNull();
      expect(read.edge!.width, `N=${n} ${scheme} computed border width`).toBe("3px");
      expect(read.edge!.style, `N=${n} ${scheme} computed border style`).toBe("solid");
      expect(read.edge!.tokenHex.toLowerCase(), `N=${n} ${scheme} --color-card-edge hex`).toBe(TOKENS[scheme].hex);
      expect(read.edge!.tokenRgb, `N=${n} ${scheme} resolved token colour`).toBe(TOKENS[scheme].rgb);
      expect(read.edge!.color, `N=${n} ${scheme} computed border colour`).toBe(TOKENS[scheme].rgb);
      expect(read.deck, `N=${n} ${scheme} deck present`).not.toBeNull();
      expect(read.deck!.width, `N=${n} ${scheme} deck width`).toBeGreaterThan(0);
      expect(read.deck!.height, `N=${n} ${scheme} deck height`).toBeGreaterThan(0);
      expect(read.deckAriaHidden, `N=${n} ${scheme} deck aria-hidden`).toBe("true");
      expect(read.deckParents, `N=${n} ${scheme} deck inside the aria-hidden felt`).toBe(true);
      expect(read.deckText, `N=${n} ${scheme} deck text-free`).toBe("");
      expect(read.deckFocusable, `N=${n} ${scheme} deck focusable descendants`).toBe(0);
      expect(read.tableFocusable, `N=${n} ${scheme} table focusable elements`).toBe(0);
      expect(read.felt, `N=${n} ${scheme} table box`).not.toBeNull();
      expect(read.deck!.left, `N=${n} ${scheme} deck inside table left`).toBeGreaterThanOrEqual(read.felt!.left - 0.5);
      expect(read.deck!.top, `N=${n} ${scheme} deck inside table top`).toBeGreaterThanOrEqual(read.felt!.top - 0.5);
      expect(read.deck!.right, `N=${n} ${scheme} deck inside table right`).toBeLessThanOrEqual(read.felt!.right + 0.5);
      expect(read.deck!.bottom, `N=${n} ${scheme} deck inside table bottom`).toBeLessThanOrEqual(read.felt!.bottom + 0.5);
      expect(read.pool, `N=${n} ${scheme} pool area`).not.toBeNull();
      expect(overlaps(read.deck!, read.pool!), `N=${n} ${scheme} deck clear of the pool`).toBe(false);
      expect(read.seats.length, `N=${n} ${scheme} seats measured`).toBe(n);
      for (const [i, seat] of read.seats.entries()) expect(overlaps(read.deck!, seat), `N=${n} ${scheme} deck clear of seat ${i}`).toBe(false);
      const shot = testInfo.outputPath(`felt-deck-${n}-${scheme}-390x844.png`);
      await p.screenshot({ path: shot });
      await testInfo.attach(`felt green edge and deck N=${n} ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
      const greenBox = (await p.locator("[data-area='green']").boundingBox())!;
      const union = {
        left: Math.max(0, Math.min(greenBox.x, read.deck!.left) - 6),
        top: Math.max(0, Math.min(greenBox.y, read.deck!.top) - 6),
        right: Math.min(390, Math.max(greenBox.x + greenBox.width, read.deck!.right) + 6),
        bottom: Math.max(greenBox.y + greenBox.height, read.deck!.bottom) + 6,
      };
      const closeShot = testInfo.outputPath(`felt-deck-${n}-${scheme}-closeup.png`);
      await p.screenshot({ path: closeShot, clip: { x: union.left, y: union.top, width: union.right - union.left, height: union.bottom - union.top } });
      await testInfo.attach(`felt green edge and deck N=${n} ${scheme} close-up`, { path: closeShot, contentType: "image/png" });
    }
    await p.evaluate(() => { delete document.documentElement.dataset["theme"]; });
    await scan(p, `felt green edge and deck N=${n} at 390x844`);
  }
});

// #195 (LLD 7 section 7.1a): at 390x844 the scene box is 360 px square, so the strip text (16 px padding), the felt and every
// seat of N 3 to 10 keep at least 8 px side gutters with no sideways scroll; the fluid width is 360 at 390 and 360, 480 at 768.
test("gutter at 390x844 for N 3 to 10 and fluid box widths (#195)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins its own 390, 360 and 768 px phone widths");
  test.slow();
  test.setTimeout(300_000);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  for (const [width, expected] of [[390, 360], [360, 360], [768, 480]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator("[data-felt]")).toBeVisible();
    const box = (await page.locator("[data-felt]").boundingBox())!;
    expect(Math.abs(box.width - expected), `lobby felt width at ${width}`).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"];
  const joined = ["Maya"];
  for (let count = 3; count <= 10; count++) {
    while (joined.length < count) {
      const name = names[joined.length - 1]!;
      await joinByCode(await device(), game.code, name);
      joined.push(name);
    }
    await expectPlayers(page, joined);
    await expect(page.locator("ol[aria-label='Seats at the table'] > li")).toHaveCount(count);
    await expect(page.locator("[data-standings]")).toHaveCount(0); // #233: no standings band or header slot in the lobby.
    await expect(page.locator("[data-scene-header-slot]")).toHaveCount(0);
    const read = await page.evaluate(() => {
      const band = document.querySelector<HTMLElement>("[data-standings]");
      const bandLeft = band === null ? null : band.getBoundingClientRect().left;
      const status = document.querySelector<HTMLElement>("[data-game-status]");
      const statusLeft = status === null ? null : status.getBoundingClientRect().left + parseFloat(getComputedStyle(status).paddingLeft);
      const boxOf = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      };
      const felt = document.querySelector("[data-felt]");
      const surface = document.querySelector("[data-felt-surface]");
      return {
        width: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bandLeft,
        statusLeft,
        felt: felt === null ? null : boxOf(felt),
        surface: surface === null ? null : boxOf(surface),
        seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map(boxOf),
      };
    });
    expect(read.scrollWidth, `N=${count} no sideways scroll`).toBeLessThanOrEqual(read.width);
    expect(read.bandLeft, `N=${count} no lobby standings band`).toBeNull();
    // #206 review / #207: the status row keeps its 16 px gutter (the status row cell adds no padding).
    expect(read.statusLeft, `N=${count} status content`).not.toBeNull();
    expect(read.statusLeft!, `N=${count} status content gutter`).toBeGreaterThanOrEqual(8);
    expect(read.felt, `N=${count} felt`).not.toBeNull();
    expect(read.surface, `N=${count} surface`).not.toBeNull();
    for (const [nameOf, box] of [["felt", read.felt!], ["surface", read.surface!]] as const) {
      expect(box.left, `N=${count} ${nameOf} left`).toBeGreaterThanOrEqual(8);
      expect(read.width - box.right, `N=${count} ${nameOf} right`).toBeGreaterThanOrEqual(8);
    }
    expect(read.seats).toHaveLength(count);
    read.seats.forEach((box, i) => {
      expect(box.left, `N=${count} seat ${i} left`).toBeGreaterThanOrEqual(8);
      expect(read.width - box.right, `N=${count} seat ${i} right`).toBeGreaterThanOrEqual(8);
    });
    if (count === 3 || count === 10) {
      const shot = testInfo.outputPath(`gutter-${count}-390x844.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`gutter ${count} seats at 390x844`, { path: shot, contentType: "image/png" });
    }
  }
});

// #195 (LLD 7 section 7.1a): at 844x390 landscape the N=4 table column keeps 16 px on the right (landscape:pr-4) and the strip,
// felt, surface and every seat keep at least 8 px horizontal clearance from the left/right viewport edges with no sideways
// scroll. The short-landscape hand fold (vertical fit at scroll 0) is #206's L1 in hand-fold; this case keeps the gutter pin.
test("landscape 844x390 N=4 keeps the right gutter and horizontal seat edges 8 px clear (#195)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to the 844x390 landscape phone viewport");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  for (const name of ["Ana", "Sam", "Lee"]) await joinByCode(await device(), game.code, name);
  await expectPlayers(page, ["Maya", "Ana", "Sam", "Lee"]);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator("ol[aria-label='Seats at the table'] > li")).toHaveCount(4);
  await expect(page.locator("[data-standings]")).toHaveCount(0); // #233: no standings band or header slot in the lobby.
  await expect(page.locator("[data-scene-header-slot]")).toHaveCount(0);
  const read = await page.evaluate(() => {
    const band = document.querySelector<HTMLElement>("[data-standings]");
    const bandLeft = band === null ? null : band.getBoundingClientRect().left;
    const boxOf = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
    };
    const felt = document.querySelector("[data-felt]");
    const surface = document.querySelector("[data-felt-surface]");
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      bandLeft,
      felt: felt === null ? null : boxOf(felt),
      surface: surface === null ? null : boxOf(surface),
      seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map(boxOf),
    };
  });
  expect(read.scrollWidth).toBeLessThanOrEqual(read.width);
  expect(read.bandLeft, "no standings band in the lobby").toBeNull();
  expect(read.felt).not.toBeNull();
  expect(read.surface).not.toBeNull();
  // #242: the 360 px layout box is painted at .911 (327.96 px) about its top centre, so the 16 px scene gutter gains 16 px of centring.
  expect(Math.abs(read.felt!.width - 328)).toBeLessThanOrEqual(1);
  expect(Math.abs((read.width - read.felt!.right) - 32), "landscape right gutter").toBeLessThanOrEqual(1);
  for (const [nameOf, box] of [["felt", read.felt!], ["surface", read.surface!]] as const) {
    expect(box.left, `${nameOf} left`).toBeGreaterThanOrEqual(8);
    expect(read.width - box.right, `${nameOf} right`).toBeGreaterThanOrEqual(8);
  }
  expect(read.seats).toHaveLength(4);
  read.seats.forEach((box, i) => {
    expect(box.left, `seat ${i} left`).toBeGreaterThanOrEqual(8);
    expect(read.width - box.right, `seat ${i} right`).toBeGreaterThanOrEqual(8);
  });
});

// #207 V4 (LLD 7 sections 7.1a, 7.2 and 9.1): the tinted standings HUD band at 390x844 (Pixel) and 1280x800 (desktop)
// on a live hand with a round. The visible HUD is visible and aria-hidden with three exact slots; the accessible line stays
// present as its sr-only sibling; the band sits inside the px-4 header slot with its outer edge on the status row's 16 px
// gutter, grows to the talk trigger on the same row, keeps the 44 px row and scrolls nowhere; the three 11/13 px slots stay
// on one line with no wrapping or overflow at both widths (height bounds, pinned against a planted narrow-band wrap);
// axe passes both schemes and viewport screenshots attach for the eye check (no pixel-diff gate).
test("V4 standings HUD band at 390x844 and 1280x800: slots, gutter, row geometry, screenshots and axe (#207)", async ({ page, device }, testInfo) => {
  bothProjects(testInfo, "the standings HUD band and status-row geometry are measured at 390x844 on the phone project and 1280x800 on the desktop project; band wrap and gutters differ by width");
  test.slow();
  test.setTimeout(300_000);
  const size = testInfo.project.name === "pixel" ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const { players } = await reachHand(page, device, 3, size);
  const p = players[0]!;
  await p.setViewportSize(size);
  await p.evaluate(() => window.scrollTo(0, 0));
  await expect(p.locator('[data-screen="hand"]')).toBeVisible({ timeout: 30_000 });
  const block = p.locator("[data-standings]");
  await expect(block).toHaveCount(1);
  const hud = p.locator("[data-standings-hud]");
  await expect(hud).toBeVisible();
  await expect(hud).toHaveAttribute("aria-hidden", "true");
  await expect(hud.locator('[data-standings-slot="round"]')).toHaveText("Round 1");
  await expect(hud.locator('[data-standings-slot="target"]')).toHaveText("First to 2");
  await expect(hud.locator('[data-standings-slot="you"]')).toHaveText("You 0 of 2");
  const strip = block.locator("[data-standings-strip]");
  await expect(strip).toHaveCount(1);
  expect(await strip.evaluate((el) => el.textContent)).toBe("You 0 of 2 · Round 1");
  await expect(p.locator("[data-talk-trigger]")).toBeVisible({ timeout: 30_000 });
  type HudRead = {
    band: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null;
    hud: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null;
    trigger: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null;
    statusLeft: number | null;
    slotLeft: number | null;
    slotPadding: number | null;
    inSlot: boolean;
    slotPx4: boolean;
    slots: Array<{ key: string | null; width: number; height: number; scrollWidth: number; clientWidth: number; whiteSpace: string }>;
    hudScrollWidth: number;
    hudClientWidth: number;
    bandScrollWidth: number;
    bandClientWidth: number;
    bandPaddingLeft: number;
    bandPaddingRight: number;
    hudGap: number;
    w: number;
    scrollWidth: number;
  };
  const measureHud = (): Promise<HudRead> =>
    p.evaluate(() => {
      const box = (el: Element | null) => {
        if (el === null) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const slot = document.querySelector<HTMLElement>("[data-scene-header-slot]");
      const status = document.querySelector<HTMLElement>("[data-game-status]");
      const bandEl = document.querySelector<HTMLElement>("[data-standings]");
      const hudEl = document.querySelector<HTMLElement>("[data-standings-hud]");
      const bandStyle = bandEl === null ? null : getComputedStyle(bandEl);
      const hudStyle = hudEl === null ? null : getComputedStyle(hudEl);
      return {
        band: box(bandEl),
        hud: box(hudEl),
        trigger: box(document.querySelector("[data-talk-trigger]")),
        statusLeft: status === null ? null : status.getBoundingClientRect().left + parseFloat(getComputedStyle(status).paddingLeft),
        slotLeft: slot === null ? null : slot.getBoundingClientRect().left,
        slotPadding: slot === null ? null : parseFloat(getComputedStyle(slot).paddingLeft),
        inSlot: slot !== null && bandEl?.closest("[data-scene-header-slot]") === slot,
        slotPx4: slot?.className.split(/\s+/).includes("px-4") ?? false,
        slots: [...document.querySelectorAll<HTMLElement>("[data-standings-slot]")].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            key: el.getAttribute("data-standings-slot"),
            width: r.width,
            height: r.height,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            whiteSpace: getComputedStyle(el).whiteSpace,
          };
        }),
        hudScrollWidth: hudEl?.scrollWidth ?? 0,
        hudClientWidth: hudEl?.clientWidth ?? 0,
        bandScrollWidth: bandEl?.scrollWidth ?? 0,
        bandClientWidth: bandEl?.clientWidth ?? 0,
        bandPaddingLeft: bandStyle === null ? 0 : parseFloat(bandStyle.paddingLeft),
        bandPaddingRight: bandStyle === null ? 0 : parseFloat(bandStyle.paddingRight),
        hudGap: hudStyle === null ? 0 : parseFloat(hudStyle.columnGap),
        w: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
  /** One line means the band stays within the single-line height budget (27 px + 3 px) and no slot or HUD overflows or wraps. */
  const singleLineHud = (r: HudRead): boolean =>
    r.band !== null &&
    r.hud !== null &&
    r.band.height >= 24 &&
    r.band.height <= 30 &&
    r.slots.length === 3 &&
    r.slots.every((s) => s.height <= 20 && s.scrollWidth <= s.clientWidth + 1) &&
    r.hudScrollWidth <= r.hudClientWidth + 1 &&
    r.bandScrollWidth <= r.bandClientWidth + 1;
  const read = await measureHud();
  const at = JSON.stringify(read);
  expect(read.band, `band present ${at}`).not.toBeNull();
  expect(read.hud, `hud present ${at}`).not.toBeNull();
  expect(read.trigger, `talk trigger present ${at}`).not.toBeNull();
  expect(read.inSlot, `band inside the header slot ${at}`).toBe(true);
  expect(read.slotPx4, `header slot keeps px-4 ${at}`).toBe(true);
  expect(read.slotPadding, `16 px slot gutter ${at}`).toBe(16);
  expect(read.statusLeft, `status content ${at}`).not.toBeNull();
  expect(read.slotLeft, `header slot present ${at}`).not.toBeNull();
  expect(Math.abs(read.band!.left - (read.slotLeft! + read.slotPadding!)), `band outer edge on the header slot's 16 px gutter ${at}`).toBeLessThanOrEqual(1);
  if (read.w <= 640) {
    // At phone width the status row also fills the viewport-width header cell (#206), so its content shares the 16 px gutter.
    expect(Math.abs(read.band!.left - read.statusLeft!), `band outer edge and status content share one 16 px gutter ${at}`).toBeLessThanOrEqual(1);
  } else {
    // Desktop keeps the pre-existing #206 widths: the status row is a centered max-w-xl row, the header row spans the scene width.
    expect(read.statusLeft!, `desktop status row stays centered on its own max width ${at}`).toBeGreaterThan(read.band!.left);
  }
  expect(read.band!.right, `band left of the talk trigger ${at}`).toBeLessThanOrEqual(read.trigger!.left + 0.5);
  expect(read.trigger!.left - read.band!.right, `band grows up to the talk trigger ${at}`).toBeLessThanOrEqual(24);
  expect(read.band!.top < read.trigger!.bottom && read.band!.bottom > read.trigger!.top, `band and trigger share the row ${at}`).toBe(true);
  expect(read.band!.height, `band height within the 44 px row ${at}`).toBeLessThanOrEqual(44);
  expect(singleLineHud(read), `three HUD slots on one line, band <= 30 px, no slot/HUD overflow ${at}`).toBe(true);
  expect(read.slots.map((s) => s.whiteSpace), `HUD slots do not wrap ${at}`).toEqual(["nowrap", "nowrap", "nowrap"]);
  expect(read.scrollWidth, `no sideways scroll ${at}`).toBeLessThanOrEqual(read.w);
  // Planted negative control: squeezing the band into 90 px must wrap the slots and fail the same single-line predicate.
  await p.evaluate(() => {
    const band = document.querySelector<HTMLElement>("[data-standings]");
    if (band !== null) band.style.maxWidth = "90px";
  });
  const planted = await measureHud();
  expect(singleLineHud(planted), `planted narrow band must fail the single-line bounds ${JSON.stringify(planted)}`).toBe(false);
  await p.evaluate(() => {
    const band = document.querySelector<HTMLElement>("[data-standings]");
    if (band !== null) band.style.removeProperty("max-width");
  });
  expect(singleLineHud(await measureHud()), "real band restored after the planted control").toBe(true);
  await scan(p, `standings HUD at ${size.width}x${size.height}`);
  const shot = testInfo.outputPath(`standings-hud-${size.width}x${size.height}.png`);
  await p.screenshot({ path: shot });
  await testInfo.attach(`standings HUD at ${size.width}x${size.height}`, { path: shot, contentType: "image/png" });
});

// #206 E5 (LLD 7 section 7.1a): the short-landscape rule `(orientation: landscape) and (max-height: 500px)` must not
// apply at 1280x720. The desktop layout stays untouched: the header spans both columns above the 360 px table column,
// the table top remains the measured header position plus the clearance (the 88 px header cell and 12 px; the status row is empty live and the #229 offline note is a
// fixed overlay that adds no height), and the bottom region remains the stacked 192 px bar with pitch + Play. Runs on the
// desktop project; a loosened media rule (bare landscape) fails this control.
test("E5 desktop negative control 1280x720: the short-landscape rule is inactive, header spans both columns and the stacked 192 px bar stays", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the desktop negative control runs on the desktop project");
  test.slow();
  const { players } = await reachHand(page, device, 4, { width: 1280, height: 720 });
  let player: Page | undefined;
  for (const candidate of players) {
    if ((await candidate.locator('a[href$="/host"]').count()) === 0) {
      player = candidate;
      break;
    }
  }
  expect(player, "a non-host non-judge player on the hand").toBeDefined();
  await player!.evaluate(() => window.scrollTo(0, 0));
  const read = await player!.evaluate(() => {
    const box = (el: Element | null) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const scene = document.querySelector("[data-table-scene]")!;
    const header = document.querySelector("[data-scene-header]")!;
    const felt = document.querySelector("[data-felt]")!;
    const bottom = document.querySelector("[data-confirm-region]") ?? document.querySelector("[data-confirm-bar]")!;
    const input = bottom.querySelector("input")!;
    const play = Array.from(bottom.querySelectorAll("button")).find((b) => b.textContent!.startsWith("Play"))!;
    return {
      scene: box(scene),
      header: box(header),
      felt: box(felt),
      bottom: box(bottom),
      input: box(input),
      play: box(play),
      columns: getComputedStyle(scene).gridTemplateColumns.split(" ").filter(Boolean),
      bottomPosition: getComputedStyle(bottom).position,
      headerRight: header.getBoundingClientRect().right,
      // Diagnostic: what the header cell holds at read time (children with their heights), so a missing status row is visible in the failure.
      headerChildren: Array.from(header.querySelectorAll("*")).slice(0, 12).map((el) => `${el.tagName.toLowerCase()}${el.getAttribute("data-game-status") !== null ? "[status]" : ""}:${Math.round(el.getBoundingClientRect().height)}:${(el.textContent ?? "").trim().slice(0, 24)}`),
    };
  });
  const at = JSON.stringify(read);
  expect(read.felt, `table column present ${at}`).not.toBeNull();
  expect(Math.abs(read.felt!.width - 360), `desktop table column width ${at}`).toBeLessThanOrEqual(1);
  // The table sits `TABLE_CLEARANCE_PX` (#224) below the header cell's bottom edge (the short-landscape rule would pull it up to row 1),
  // and that edge is the 44 px standings row plus the 36 px status row only while the connection chip or a notice shows: a steady
  // live player has no status row, so the measured 80 is the upper bound and 44 the floor (#219: CI read 44 for a live player).
  expect(Math.abs(read.felt!.top - (read.header!.bottom + TABLE_CLEARANCE_PX)), `desktop table top the clearance below the header's bottom edge ${at}`).toBeLessThanOrEqual(1);
  expect(read.felt!.top, `desktop table top no higher than the standings row ${at}`).toBeGreaterThanOrEqual(MEASURED_1280x720.header + TABLE_CLEARANCE_PX - 36 - 1);
  expect(read.felt!.top, `desktop table top no lower than the measured header ${at}`).toBeLessThanOrEqual(MEASURED_1280x720.header + TABLE_CLEARANCE_PX + 1);
  expect(read.columns.length, `two landscape columns ${at}`).toBe(2);
  expect(read.header!.left, `header starts at the scene left ${at}`).toBeLessThanOrEqual(read.felt!.left + 0.5);
  expect(read.header!.right, `header spans both columns across the table ${at}`).toBeGreaterThanOrEqual(read.felt!.right - 0.5);
  expect(read.header!.bottom, `header above the table ${at}`).toBeLessThanOrEqual(read.felt!.top + 0.5);
  expect(Math.abs(read.bottom!.height - 192), `stacked 192 px confirm region ${at}`).toBeLessThanOrEqual(1);
  expect(read.bottomPosition, `the stacked region is sticky ${at}`).toBe("sticky");
  expect(read.input, `pitch field in the stacked bar ${at}`).not.toBeNull();
  expect(read.play, `Play in the stacked bar ${at}`).not.toBeNull();
  expect(read.input!.bottom, `pitch above Play ${at}`).toBeLessThanOrEqual(read.play!.top + 0.5);
  expect(read.play!.bottom, `Play inside the viewport ${at}`).toBeLessThanOrEqual(720 + 0.5);
});

// #206 review (LLD 7 section 7.1a): at 844x390 the Spectating banner sits in its own row in column 1 between the header cell
// and the screen, clear of both the screen and the table column, and the table column spans rows 1 to 3 (the seat list shares its top); since #242 that top is 56 px below the header cell's top, under the band and its clearance.
test("#206 short landscape 844x390: the Spectating banner sits clear of the screen and table, and the table top sits under the band", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the short-landscape phone check runs on the pixel project");
  test.slow();
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const [ana, sam, lee] = [await device(), await device(), await device()];
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"], [lee, "Lee"]] as const) await joinByCode(p, game.code, name);
  for (const p of [page, ana, sam, lee]) await expectPlayers(p, ["Maya", "Ana", "Sam", "Lee"]);
  // The unseated host is the spectator scene: leave the seat before starting.
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator('[data-screen="board"]')).toBeVisible({ timeout: 30_000 });
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator("[data-banner='spectating']")).toBeVisible();
  await expect(page.locator("[data-standings-hud]")).toBeVisible();
  const read = await page.evaluate(() => {
    const box = (el: Element | null) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const status = document.querySelector<HTMLElement>("[data-game-status]");
    const band = document.querySelector<HTMLElement>("[data-standings]");
    return {
      banner: box(document.querySelector("[data-banner='spectating']")),
      screen: box(document.querySelector("[data-screen-wrap]")),
      header: box(document.querySelector("[data-scene-header]")),
      felt: box(document.querySelector("[data-felt]")),
      seats: box(document.querySelector("ol[aria-label='Seats at the table']")),
      statusLeft: status === null ? null : status.getBoundingClientRect().left + parseFloat(getComputedStyle(status).paddingLeft),
      bandLeft: band === null ? null : band.getBoundingClientRect().left,
      w: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  const at = JSON.stringify(read);
  expect(read.banner, `banner present ${at}`).not.toBeNull();
  expect(read.screen, `screen present ${at}`).not.toBeNull();
  expect(read.felt, `table present ${at}`).not.toBeNull();
  expect(read.seats, `seat list present ${at}`).not.toBeNull();
  expect(read.scrollWidth, `no sideways scroll ${at}`).toBeLessThanOrEqual(read.w);
  // Clear of the header above, the screen below, and the table column to the right.
  expect(read.banner!.top, `banner below the header ${at}`).toBeGreaterThanOrEqual(read.header!.bottom - 0.5);
  expect(read.banner!.bottom, `banner above the screen ${at}`).toBeLessThanOrEqual(read.screen!.top + 0.5);
  expect(read.banner!.right, `banner clear of the table column ${at}`).toBeLessThanOrEqual(read.felt!.left + 0.5);
  expect(read.banner!.right, `banner clear of the seat list ${at}`).toBeLessThanOrEqual(read.seats!.left + 0.5);
  // The dedicated banner row does not move the table column off the top of the grid.
  // #242: the column starts under the 44 px band plus the 12 px clearance (it was 0 when the band covered column 1 only).
  expect(Math.abs(read.felt!.top - read.header!.top - 56), `table top is 56 px under the header top ${at}`).toBeLessThanOrEqual(1);
  expect(Math.abs(read.seats!.top - read.felt!.top), `seat list shares the table top ${at}`).toBeLessThanOrEqual(1);
  // The top chrome still shares the strip's 16 px gutter in short landscape (no double padding).
  expect(read.bandLeft, `standings band present ${at}`).not.toBeNull();
  expect(Math.abs(read.statusLeft! - read.bandLeft!), `status and standings band share one gutter ${at}`).toBeLessThanOrEqual(1);
});

// #206 review (LLD 7 section 7.1a): the short-landscape 4 px screen spacing is scoped to the table scene. At 844x390 the
// lobby screen inside [data-table-scene] keeps 4 px padding and gap, while a non-table screen (Host console) stays 16 px.
test("#206 short landscape 844x390 scopes the 4 px screen spacing to the table scene: Host console stays 16 px", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the short-landscape phone check runs on the pixel project");
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await expectPlayers(page, ["Maya"]);
  await page.setViewportSize({ width: 844, height: 390 });
  const spacing = (selector: string) => page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (el === null) return null;
    const style = getComputedStyle(el);
    return { paddingTop: parseFloat(style.paddingTop), paddingLeft: parseFloat(style.paddingLeft), rowGap: parseFloat(style.rowGap), inScene: el.closest("[data-table-scene]") !== null };
  }, selector);
  const lobby = await spacing('[data-screen="lobby"]');
  expect(lobby, "lobby screen present").not.toBeNull();
  expect(lobby!.inScene, "lobby screen inside the table scene").toBe(true);
  expect(lobby!.paddingLeft, "table scene screen padding").toBe(4);
  expect(lobby!.paddingTop, "table scene screen padding").toBe(4);
  expect(lobby!.rowGap, "table scene screen gap").toBe(4);
  await openHostConsole(page);
  const consoleScreen = await spacing('[data-screen="host-console"]');
  expect(consoleScreen, "host console screen present").not.toBeNull();
  expect(consoleScreen!.inScene, "host console outside the table scene").toBe(false);
  expect(consoleScreen!.paddingLeft, "non-table screen keeps 16 px padding").toBe(16);
  expect(consoleScreen!.paddingTop, "non-table screen keeps 16 px padding").toBe(16);
  expect(consoleScreen!.rowGap, "non-table screen keeps 16 px gap").toBe(16);
});

// #196 (LLD 7 sections 7.1a and 11.3, ruling FS2 A): at 390x844 the full seat for N=3, 4 and 5 in light and dark is a
// transparent 80x120 stack with a 40 px framed avatar tile, leaves the felt clear at the midpoints between adjacent seat
// centres, shows the here caption and Host badge as visible text, attaches six viewport screenshots for the slice-gate
// human eye check (no pixel-diff gate, Q4a) and passes axe in both schemes. Written red at the base; Chromium is the slice gate.
test("full seats at 390x844 for N=3, 4 and 5 in light and dark: transparent outer, 40 px avatar, felt between seats, text, screenshots and axe (#196)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  await page.setViewportSize({ width: 390, height: 844 });
  const names = ["Ana", "Sam", "Lee", "Kai"];
  const joined = ["Maya"];
  for (let count = 3; count <= 5; count++) {
    while (joined.length < count) {
      const name = names[joined.length - 1]!;
      await joinByCode(await device(), game.code, name);
      joined.push(name);
    }
    await expectPlayers(page, joined);
    const seats = page.locator("ol[aria-label='Seats at the table'] > li");
    await expect(seats).toHaveCount(count);
    await expect(page.locator("[data-seat][data-density='full']")).toHaveCount(count);
    await settled(page);
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
      const read = await page.evaluate(() => {
        const seatEls = [...document.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li[data-seat]")];
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        };
        const surfaces: Array<{ left: number; top: number; right: number; bottom: number }> = [];
        for (const seat of seatEls) {
          for (const el of seat.querySelectorAll("[data-seat-tile], [data-caption], [data-badges]")) surfaces.push(rect(el));
          const name = seat.querySelector("[data-seat-name]");
          if (name?.parentElement) surfaces.push(rect(name.parentElement));
        }
        const centers = seatEls.map((seat) => {
          const r = seat.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        const midpoints = centers.map((a, i) => {
          const b = centers[(i + 1) % centers.length]!;
          return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        });
        const covers = (p: { x: number; y: number }, r: { left: number; top: number; right: number; bottom: number }) =>
          p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
        return {
          outer: seatEls.map((seat) => {
            const s = getComputedStyle(seat);
            return { background: s.backgroundColor, borders: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth] };
          }),
          avatars: seatEls.map((seat) => {
            const r = seat.querySelector("[data-avatar]")!.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
          midpointsCoveredBySurface: midpoints.filter((p) => surfaces.some((r) => covers(p, r))).length,
          midpointsCoveredBySeat: midpoints.filter((p) => {
            const el = document.elementFromPoint(p.x, p.y);
            return el !== null && el.closest("[data-seat]") !== null;
          }).length,
          captions: seatEls.map((seat) => seat.querySelector("[data-caption]")?.textContent ?? ""),
        };
      });
      for (const [i, outer] of read.outer.entries()) {
        expect(outer.background, `${count} seats ${scheme} seat ${i} background`).toBe("rgba(0, 0, 0, 0)");
        expect(outer.borders, `${count} seats ${scheme} seat ${i} border`).toEqual(["0px", "0px", "0px", "0px"]);
      }
      expect(read.avatars).toHaveLength(count);
      for (const a of read.avatars) {
        expect(a.width, `${count} seats ${scheme} avatar width`).toBeCloseTo(40, 0);
        expect(a.height, `${count} seats ${scheme} avatar height`).toBeCloseTo(40, 0);
      }
      expect(read.midpointsCoveredBySurface, `${count} seats ${scheme} felt clear between seats`).toBe(0);
      expect(read.midpointsCoveredBySeat, `${count} seats ${scheme} no seat at midpoints`).toBe(0);
      expect(read.captions).toEqual(Array.from({ length: count }, () => "here"));
      await expect(page.locator("[data-seat] [data-badge='host']")).toHaveText("Host");
      await expect(page.locator("[data-seat] [data-badge='host']")).toBeVisible();
      await expect(page.locator("[data-seat] [data-caption]").first()).toBeVisible();
      const shot = testInfo.outputPath(`full-seat-${count}-${scheme}-390x844.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`full seats ${count} ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
    }
    await page.evaluate(() => { delete document.documentElement.dataset["theme"]; });
    await scan(page, `full seats ${count} at 390x844`);
  }
});

// #196 (FS2 A): one real scored N=3 round at 390x844 shows Judge, Leader, Host and the caption as visible text on full seats,
// attaches a viewport screenshot for the slice-gate eye check and passes axe in both schemes.
test("scored N=3 round at 390x844 shows Judge, Leader, Host and caption on full seats with screenshot and axe (#196)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  const pages = [page, ana, sam];
  for (const p of pages) {
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ reducedMotion: "reduce" });
  }
  await expectPlayers(page, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  for (const p of pages) {
    if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
  }
  let judge: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.locator('[data-screen="judgeReveal"]').isVisible().catch(() => false)) return (judge = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  const card = judge!.locator('[data-screen="judgeReveal"] [role="radio"]').first();
  await expect(card).toBeEnabled({ timeout: 30_000 });
  await card.click();
  const pick = judge!.getByRole("button", { name: /^Pick "/ });
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  await pick.click();
  // The winner gains one point (Leader badge) and target 2 keeps the game live; dismiss the result toast before the shot.
  await expect.poll(async () => page.locator("[data-seat] [data-badge='leader']").count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  for (const p of pages) await dismissResult(p);
  await expect(page.locator("[data-result]")).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator("ol[aria-label='Seats at the table'] > li")).toHaveCount(3);
  await expect(page.locator("[data-seat][data-density='full']")).toHaveCount(3);
  for (const [kind, text] of [["judge", "Judge"], ["leader", "Leader"], ["host", "Host"]] as const) {
    const badge = page.locator(`[data-seat] [data-badge='${kind}']`);
    await expect(badge).toHaveCount(1);
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(text);
  }
  const captions = page.locator("[data-seat] [data-caption]");
  await expect(captions).toHaveCount(3);
  for (const caption of await captions.all()) {
    await expect(caption).toBeVisible();
    expect((await caption.textContent())?.trim().length ?? 0).toBeGreaterThan(0);
  }
  await settled(page);
  const shot = testInfo.outputPath("scored-round-3-390x844.png");
  await page.screenshot({ path: shot });
  await testInfo.attach("scored round N=3 at 390x844", { path: shot, contentType: "image/png" });
  await scan(page, "scored round N=3 at 390x844");
});

// #197 (LLD 7 sections 7.1a, 9.1 and 11.3): face-up felt pool cards are text-free red shapes while judging at 390x844; every
// player writes ten long single-word cards so the old 24x36 px clipped-text case is exercised on every revealed card. The
// screen's reveal list keeps every full text, N=4 clears the green area and every seat (G6), N=10 keeps the unchanged
// compact pool box, axe passes in both schemes, and viewport plus pool close-up screenshots are attached for the slice-gate
// human eye check (no pixel-diff gate). Written red at the base (the face-up pool card renders a clamped text span);
// Chromium is the slice gate.
const LONG_CARD_TOKENS = Array.from({ length: 10 }, (_, i) => `Supercalifragilisticexpialidocious${String.fromCharCode(97 + i)}`);

async function writeLongCards(page: Page, tokens: readonly string[] = LONG_CARD_TOKENS): Promise<void> {
  await expect(page.locator('[data-screen="write"]')).toBeVisible();
  for (let i = 1; i <= 10; i++) {
    if (i > 1) await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByRole("textbox", { name: `Red card ${i}`, exact: true }).fill(tokens[i - 1]!);
  }
  await page.keyboard.press("Tab");
  await expect(page.getByText(/^Still to go: 0 red$/)).toBeVisible({ timeout: 30_000 });
  const finish = page.getByRole("button", { name: "Finish writing" });
  await expect(finish).toBeEnabled({ timeout: 30_000 });
  await finish.click();
}

async function assertFaceUpPoolAt390x844(page: Page, device: () => Promise<Page>, n: number, testInfo: TestInfo): Promise<void> {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"].slice(0, n - 1);
  const others: Page[] = [];
  for (const name of names) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  const pages = [page, ...others];
  for (const p of pages) {
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ reducedMotion: "reduce" });
  }
  await expectPlayers(page, ["Maya", ...names]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeLongCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  // Every non-judge plays their first long-word card; the last play moves the round to judging.
  let plays = 0;
  for (const p of pages) {
    if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    plays += 1;
  }
  expect(plays, `N=${n} non-judge plays`).toBe(n - 1);
  let observer: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.locator('[data-screen="judgeReveal"], [data-screen="judgingWait"]').isVisible().catch(() => false)) { observer = p; return true; }
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  const view = observer!;
  await expect(view.locator("[data-area='pool'] [data-pool-card]:not([data-pool-facedown])")).toHaveCount(n - 1);
  await expect(view.locator("[data-screen] [data-card][data-submission-id]")).toHaveCount(n - 1);
  await settled(view);
  await view.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const read = await view.evaluate(() => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const poolEl = document.querySelector<HTMLElement>("[data-area='pool']")!;
    const feltEl = document.querySelector<HTMLElement>("[data-felt]")!;
    const cards = [...document.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]:not([data-pool-facedown])")];
    return {
      pool: box(poolEl),
      felt: box(feltEl),
      green: box(document.querySelector("[data-area='green']")!),
      seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map(box),
      cards: cards.map((c) => ({
        text: c.textContent ?? "",
        classes: c.className,
        box: box(c),
        clip: { scrollWidth: c.scrollWidth, clientWidth: c.clientWidth, scrollHeight: c.scrollHeight, clientHeight: c.clientHeight },
        marks: [...c.children].map((m) => ({ text: m.textContent ?? "", box: box(m) })),
      })),
      screen: [...document.querySelectorAll<HTMLElement>("[data-screen] [data-card][data-submission-id]")].map((c) => c.querySelector("[data-card-text]")?.textContent ?? ""),
    };
  });
  expect(read.cards).toHaveLength(n - 1);
  for (const card of read.cards) {
    expect(card.text, `N=${n} face-up pool card text`).toBe("");
    expect(card.clip.scrollWidth, `N=${n} face-up card width clip`).toBeLessThanOrEqual(card.clip.clientWidth);
    expect(card.clip.scrollHeight, `N=${n} face-up card height clip`).toBeLessThanOrEqual(card.clip.clientHeight);
    expect(card.box.left, `N=${n} face-up card inside pool left`).toBeGreaterThanOrEqual(read.pool.left - 1);
    expect(card.box.top, `N=${n} face-up card inside pool top`).toBeGreaterThanOrEqual(read.pool.top - 1);
    expect(card.box.right, `N=${n} face-up card inside pool right`).toBeLessThanOrEqual(read.pool.right + 1);
    expect(card.box.bottom, `N=${n} face-up card inside pool bottom`).toBeLessThanOrEqual(read.pool.bottom + 1);
    expect(card.box.left, `N=${n} face-up card inside box left`).toBeGreaterThanOrEqual(read.felt.left - 1);
    expect(card.box.top, `N=${n} face-up card inside box top`).toBeGreaterThanOrEqual(read.felt.top - 1);
    expect(card.box.right, `N=${n} face-up card inside box right`).toBeLessThanOrEqual(read.felt.right + 1);
    expect(card.box.bottom, `N=${n} face-up card inside box bottom`).toBeLessThanOrEqual(read.felt.bottom + 1);
    expect(card.box.width, `N=${n} face-up card width`).toBeCloseTo(24, 0);
    expect(card.box.height, `N=${n} face-up card height`).toBeCloseTo(36, 0);
    expect(card.marks, `N=${n} face-up card mark`).toHaveLength(1);
    expect(card.marks[0]!.text, `N=${n} face-up mark text`).toBe("");
    expect(card.marks[0]!.box.width * card.marks[0]!.box.height, `N=${n} face-up mark visible`).toBeGreaterThan(0);
  }
  // #197 geometry: the N=4 full-density pool clears the green area and every seat (G6); compact keeps the 72% / 68% box.
  const density = n <= 5 ? "full" : "compact";
  expect(read.pool.width, `N=${n} pool width`).toBeCloseTo(POOL_WIDTH[density] * read.felt.width, 0);
  expect((read.pool.left + read.pool.right) / 2, `N=${n} pool centred x`).toBeCloseTo((read.felt.left + read.felt.right) / 2, 0);
  expect((read.pool.top + read.pool.bottom) / 2, `N=${n} pool top centre`).toBeCloseTo(read.felt.top + POOL_TOP[density] * read.felt.height, 0);
  expect(read.pool.height, `N=${n} pool height`).toBeCloseTo(36, 0);
  if (n === 4) {
    expect(read.seats, "N=4 seats measured for clearance").toHaveLength(n);
    const overlaps = (a: typeof read.pool, b: typeof read.pool) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    expect(overlaps(read.pool, read.green), `N=4 pool clears the green area`).toBe(false);
    for (const [i, seat] of read.seats.entries()) expect(overlaps(read.pool, seat), `N=4 pool clears seat ${i}`).toBe(false);
  }
  // The screen's reveal list keeps every long single-word text in full; the felt no longer duplicates words.
  expect(read.screen).toHaveLength(n - 1);
  for (const text of read.screen) expect(text, `N=${n} screen reveal full text`).toMatch(/^Supercalifragilisticexpialidocious[a-z]$/);
  for (const scheme of ["light", "dark"] as const) {
    await view.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const shot = testInfo.outputPath(`face-up-pool-${n}-${scheme}-390x844.png`);
    await view.screenshot({ path: shot });
    await testInfo.attach(`face-up pool ${n} ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
  }
  await view.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  const closeup = testInfo.outputPath(`face-up-pool-${n}-closeup.png`);
  await view.locator("[data-area='pool']").screenshot({ path: closeup });
  await testInfo.attach(`face-up pool ${n} close-up`, { path: closeup, contentType: "image/png" });
  await scan(view, `face-up pool N=${n} at 390x844`);
}

test("face-up pool cards are text-free shapes at 390x844 for N=4 with full screen reveal text, screenshots and axe (#197)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await assertFaceUpPoolAt390x844(page, device, 4, testInfo);
});

test("face-up pool cards are text-free shapes at 390x844 for N=10 compact with full screen reveal text, screenshots and axe (#197)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await assertFaceUpPoolAt390x844(page, device, 10, testInfo);
});

// #253 (LLD 7 sections 7.1a, 7.2 and 11.3): on Submitted at 390x844 the felt draws every submittedBy id, including the
// viewer's own play, as the same plain face-down red back; no own/Yours hook or face-up mark exists, and the callout carries
// the full note with the You played: prefix. N=4 full is the tightest open-round state (2 submitted incl. viewer, 2 backs); N=10
// compact has 8 submitted incl. viewer (8 backs) and one non-judge still choosing. All pool cards stay inside the pool area
// and table box, clear of every seat; light/dark screenshots and pool close-ups attach, axe passes both schemes.
async function assertSubmittedBacksAt390x844(page: Page, device: () => Promise<Page>, n: number, testInfo: TestInfo): Promise<void> {
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"].slice(0, n - 1);
  const others: Page[] = [];
  for (const name of names) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  const pages = [page, ...others];
  for (const p of pages) await p.setViewportSize({ width: 390, height: 844 });
  await expectPlayers(page, ["Maya", ...names]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  const players: Page[] = [];
  for (const p of pages) if (await p.locator('[data-screen="hand"]').isVisible()) players.push(p);
  expect(players, `N=${n} non-judge seats`).toHaveLength(n - 1);
  const viewerIndex = n - 3;
  const viewer = players[viewerIndex]!;
  const remaining = players[viewerIndex + 1]!;
  for (const p of pages) await p.emulateMedia({ reducedMotion: "reduce" });
  const playFirst = async (p: Page) => {
    await expect(p.locator('[data-screen="hand"]')).toBeVisible({ timeout: 30_000 });
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  };
  for (const p of players.slice(0, viewerIndex)) await playFirst(p);
  await playFirst(viewer);
  await expect(remaining.locator('[data-screen="hand"]')).toBeVisible();
  await expect(viewer.locator("[data-area='pool'] [data-pool-card]")).toHaveCount(n - 2, { timeout: 30_000 });
  await expect(viewer.locator("[data-area='pool'] [data-pool-card][data-pool-facedown]")).toHaveCount(n - 2);
  await expect(viewer.locator("[data-pool-own], [data-yours]")).toHaveCount(0);
  await expect(viewer.locator("[data-area='pool'] [data-pool-card]")).toHaveText(Array.from({ length: n - 2 }, () => ""));
  const noteLocator = viewer.locator("[data-screen] [data-submitted-note]");
  await expect(noteLocator).toHaveText(/^You played: “Red card \d+”\. The judge sees plays in a shuffled order, with no names\.$/);
  const playedText = /^You played: “(.+)”\./.exec((await noteLocator.textContent()) ?? "")?.[1] ?? "";
  expect(playedText).toMatch(/^Red card \d+$/);
  await settled(viewer);
  await viewer.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const read = await viewer.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const poolEl = document.querySelector<HTMLElement>("[data-area='pool']")!;
    const feltEl = document.querySelector<HTMLElement>("[data-felt]")!;
    const cards = [...document.querySelectorAll<HTMLElement>("[data-area='pool'] [data-pool-card]")];
    return {
      pool: box(poolEl),
      felt: box(feltEl),
      seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map(box),
      cards: cards.map((c) => ({
        own: c.hasAttribute("data-pool-own"),
        faceDown: c.hasAttribute("data-pool-facedown"),
        cardHook: c.getAttribute("data-pool-card"),
        pose: c.getAttribute("data-pose"),
        text: c.textContent ?? "",
        children: c.children.length,
        classes: c.className,
        box: box(c),
        leak: c.getAttributeNames().filter((a) => /seat|player|owner|slot|name/i.test(a)),
      })),
      ownHooks: document.querySelectorAll("[data-pool-own], [data-yours]").length,
      feltText: feltEl.textContent ?? "",
      feltHidden: feltEl.getAttribute("aria-hidden"),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  const overlap = (a: typeof read.pool, b: typeof read.pool) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  expect(read.cards, `N=${n} pool card count`).toHaveLength(n - 2);
  expect(read.ownHooks, `N=${n} own/Yours hooks`).toBe(0);
  expect(read.cards.filter((c) => c.own), `N=${n} no own card`).toHaveLength(0);
  expect(read.cards.filter((c) => c.faceDown), `N=${n} every card is a back`).toHaveLength(n - 2);
  for (const card of read.cards) {
    expect(card.text, `N=${n} pool card text`).toBe("");
    expect(card.children, `N=${n} pool card has no mark`).toBe(0);
    expect(card.cardHook, `N=${n} pool card hook`).toBe("");
    expect(card.pose, `N=${n} pool card pose`).toBe("card");
    expect(card.leak, `N=${n} pool card leak`).toEqual([]);
    expect(card.classes, `N=${n} identical back`).toBe(read.cards[0]!.classes);
    expect(card.classes, `N=${n} plain back classes`).not.toContain("justify-center");
    expect(card.box.width, `N=${n} back width`).toBeCloseTo(24, 0);
    expect(card.box.height, `N=${n} back height`).toBeCloseTo(36, 0);
    expect(card.box.left, `N=${n} card inside pool left`).toBeGreaterThanOrEqual(read.pool.left - 1);
    expect(card.box.top, `N=${n} card inside pool top`).toBeGreaterThanOrEqual(read.pool.top - 1);
    expect(card.box.right, `N=${n} card inside pool right`).toBeLessThanOrEqual(read.pool.right + 1);
    expect(card.box.bottom, `N=${n} card inside pool bottom`).toBeLessThanOrEqual(read.pool.bottom + 1);
    expect(card.box.left, `N=${n} card inside table left`).toBeGreaterThanOrEqual(read.felt.left - 1);
    expect(card.box.top, `N=${n} card inside table top`).toBeGreaterThanOrEqual(read.felt.top - 1);
    expect(card.box.right, `N=${n} card inside table right`).toBeLessThanOrEqual(read.felt.right + 1);
    expect(card.box.bottom, `N=${n} card inside table bottom`).toBeLessThanOrEqual(read.felt.bottom + 1);
    for (const seat of read.seats) {
      expect(overlap(card.box, seat), `N=${n} card clears seat`).toBe(false);
    }
  }
  expect(read.pool.height, `N=${n} pool height`).toBeCloseTo(36, 0);
  expect(read.feltText, `N=${n} no play text on felt`).not.toContain(playedText);
  expect(read.feltText, `N=${n} no Yours text on felt`).not.toContain("Yours");
  expect(read.feltHidden, `N=${n} felt aria-hidden`).toBe("true");
  expect(read.scrollWidth, `N=${n} no sideways scroll`).toBeLessThanOrEqual(read.innerWidth);
  for (const scheme of ["light", "dark"] as const) {
    await viewer.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const shot = testInfo.outputPath(`submitted-backs-${n}-${scheme}-390x844.png`);
    await viewer.screenshot({ path: shot });
    await testInfo.attach(`submitted backs ${n} ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
    const closeup = testInfo.outputPath(`submitted-backs-${n}-${scheme}-closeup.png`);
    await viewer.locator("[data-area='pool']").screenshot({ path: closeup });
    await testInfo.attach(`submitted backs pool ${n} ${scheme} close-up`, { path: closeup, contentType: "image/png" });
  }
  await viewer.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  await scan(viewer, `submitted backs N=${n} at 390x844`);
}

test("submitted pool is all plain backs at 390x844 for N=4 full, screenshots and axe (#253)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await assertSubmittedBacksAt390x844(page, device, 4, testInfo);
});

test("submitted pool is all plain backs at 390x844 for N=10 compact, screenshots and axe (#253)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(420_000);
  await assertSubmittedBacksAt390x844(page, device, 10, testInfo);
});

// #226 (LLD 7 sections 7.1a, 9.1 and 11.3; #198 superseded): a real judge pick at 390x844 (N=4 full, N=6 compact) and
// on the desktop project renders the round result frame: the gold-framed tilted lifted winning card wrapping the full
// 80-codepoint word unclipped, the paired green card, the owner caption, the 7 coloured 6 px sparkles (motion-layer nodes
// removed after the result step; static in the result DOM under reduced motion with zero WAAPI calls), the winner's +1
// bubble/lifted gold tile and the judge's judged state, all inside the table box and clear of every seat. Light/dark
// viewport and group close-up screenshots attach for the eye check and axe passes in both schemes.
const LONG_WINNER_WORD = "Supercalifragilisticexpialidocious".repeat(2) + "Antidisestab";
const LONG_WINNER_TOKENS = Array.from({ length: 10 }, () => LONG_WINNER_WORD);
const WIDE_WINNER_WORD = "😀".repeat(80);
const ORDINARY_WINNER_WORD = "The quick brown fox jumps over the lazy dog and keeps running fast and more word";
const BURST_COLOURS = ["bg-result-gold", "bg-card-red", "bg-card-green", "bg-sparkle-blue"] as const;
type BurstRecord = { width: string; height: string; className: string; text: string | null; attrs: string[]; inLayer: boolean };

async function assertRoundResultFrame(page: Page, device: () => Promise<Page>, n: number, testInfo: TestInfo, viewport: { width: number; height: number } | null): Promise<void> {
  expect(LONG_WINNER_WORD.length).toBe(80);
  const label = `${n} at ${viewport ? `${viewport.width}x${viewport.height}` : "desktop"}`;
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const names = ["Ana", "Sam", "Lee", "Kai", "Noa", "Eli", "Ora", "Uma", "Ivo"].slice(0, n - 1);
  const others: Page[] = [];
  for (const name of names) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  const pages = [page, ...others];
  if (viewport) for (const p of pages) await p.setViewportSize(viewport);
  await expectPlayers(page, ["Maya", ...names]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeLongCards(p, LONG_WINNER_TOKENS);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  let plays = 0;
  for (const p of pages) {
    if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    plays += 1;
  }
  expect(plays, `N=${n} non-judge plays`).toBe(n - 1);
  let judge: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.locator('[data-screen="judgeReveal"]').isVisible().catch(() => false)) return (judge = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  const card = judge!.locator('[data-screen="judgeReveal"] [role="radio"]').first();
  await expect(card).toBeEnabled({ timeout: 30_000 });
  await card.click();
  const pick = judge!.getByRole("button", { name: /^Pick "/ });
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  // Record the winnerLift WAAPI calls on the card and every motion-layer sparkle node added when the result plays.
  await judge!.evaluate(() => {
    const w = window as unknown as {
      __dcLifts?: Array<{ attr: string | null; keyframes: Array<Record<string, unknown>>; duration: number | null }>;
      __dcBursts?: BurstRecord[];
    };
    w.__dcLifts = [];
    w.__dcBursts = [];
    const proto = Element.prototype as unknown as { animate: (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => Animation };
    const original = proto.animate;
    proto.animate = function (this: Element, keyframes, options) {
      if (this.hasAttribute("data-result-card")) {
        const duration = typeof options === "number" ? options : options?.duration;
        w.__dcLifts!.push({
          attr: this.getAttribute("data-result-card"),
          keyframes: (Array.isArray(keyframes) ? keyframes : []).map((f) => ({ ...(f as Record<string, unknown>) })),
          duration: typeof duration === "number" ? duration : null,
        });
      }
      return original.call(this, keyframes, options);
    };
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((node) => {
      if (!(node instanceof Element)) return;
      if (node.getAttribute("data-motion") !== "winner-burst") return;
      const el = node as HTMLElement;
      w.__dcBursts!.push({
        width: el.style.width, height: el.style.height, className: el.className, text: el.textContent,
        attrs: el.getAttributeNames(), inLayer: el.closest("[aria-hidden='true']")?.hasAttribute("data-motion-layer") ?? false,
      });
    }))).observe(document, { childList: true, subtree: true });
  });
  await pick.click();
  const winner = judge!.locator("[data-result-card]");
  await expect(winner).toBeVisible({ timeout: 30_000 });
  await expect(winner).toContainText(LONG_WINNER_WORD, { timeout: 30_000 });
  await expect.poll(async () => judge!.evaluate(() => (window as unknown as { __dcLifts?: Array<{ attr: string | null }> }).__dcLifts?.length ?? 0), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  const lifts = await judge!.evaluate(() => (window as unknown as { __dcLifts?: Array<{ attr: string | null; keyframes: Array<Record<string, unknown>>; duration: number | null }> }).__dcLifts ?? []);
  expect(lifts, `${label} winnerLift calls`).toHaveLength(1);
  const lift = lifts[0]!;
  expect(lift.attr, `${label} winnerLift target`).toBe(await winner.getAttribute("data-result-card"));
  expect(lift.duration, `${label} winnerLift duration`).toBe(500);
  const transforms = lift.keyframes.map((frame) => String(frame["transform"] ?? ""));
  // The mock-like frame on the felt: framed/tilted/hard-shadowed card derived from RESULT_LAYOUT, paired green, owner
  // caption and seat states.
  const density = n < 6 ? "full" : "compact";
  const layout = RESULT_LAYOUT[density];
  expect(transforms[0], `${label} winnerLift composed start`).toBe(`translateY(${28 - layout.card.liftPx}px) rotate(${layout.card.tiltDeg}deg) scale(0.92)`);
  expect(transforms.at(-1) ?? "", `${label} winnerLift composed end`).toBe(`translateY(-${layout.card.liftPx}px) rotate(${layout.card.tiltDeg}deg) scale(1)`);
  expect(transforms.at(-1) ?? "", `${label} winnerLift end contains inline tilt/lift`).toContain(`translateY(-${layout.card.liftPx}px) rotate(${layout.card.tiltDeg}deg)`);
  expect((await winner.getAttribute("class")) ?? "", `${label} card gold token`).toContain("bg-result-gold");
  const cardStyle = await winner.evaluate((el) => ({ transform: el.style.transform, padding: el.style.padding, boxShadow: el.style.boxShadow }));
  expect(cardStyle.transform, `${label} card tilt/lift from layout`).toContain(`translateY(-${layout.card.liftPx}px) rotate(${layout.card.tiltDeg}deg)`);
  expect(cardStyle.padding, `${label} card frame from layout`).toBe(`${layout.card.framePx}px`);
  expect(cardStyle.boxShadow, `${label} card shadow from layout`).toContain(`0 ${layout.card.shadowPx}px 0`);
  const green = judge!.locator("[data-result-green]");
  await expect(green).toHaveCount(1);
  await expect(green).toBeVisible();
  const owner = judge!.locator("[data-result-owner]");
  await expect(owner).toHaveCount(1);
  await expect(owner).toBeVisible();
  await expect(owner).toContainText(/ played this$/);
  await expect(judge!.locator("[data-result-sparkle]")).toHaveCount(0);
  const winnerSeat = judge!.locator("[data-seat-result='winner']");
  await expect(winnerSeat).toHaveCount(1);
  const winnerPlus = winnerSeat.locator("[data-seat-bubble='plus']");
  await expect(winnerPlus).toHaveCount(1);
  await expect(winnerPlus).toHaveText("+1");
  await expect(winnerPlus).toHaveAttribute("aria-hidden", "true");
  const winnerTileClass = (await winnerSeat.locator("[data-seat-tile]").getAttribute("class")) ?? "";
  expect(winnerTileClass, `${label} winner tile gold`).toContain("bg-result-gold");
  expect(winnerTileClass, `${label} winner tile lift`).toContain("-translate-y-1");
  const judgedSeat = judge!.locator("[data-seat-result='judged']");
  await expect(judgedSeat).toHaveCount(1);
  const judgedBubble = judgedSeat.locator("[data-seat-bubble='judged']");
  await expect(judgedBubble).toHaveText("judged");
  await expect(judgedBubble).toHaveAttribute("aria-hidden", "true");
  // #226 review: switch reduced motion and capture the static result frame before dismissing toasts sequentially, so this
  // read cannot race the #241 3 s result lifetime; the toasts are dismissed in parallel afterwards.
  await judge!.emulateMedia({ reducedMotion: "reduce" });
  await settled(judge!);
  await judge!.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const read = await judge!.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const cardEl = document.querySelector<HTMLElement>("[data-result-card]");
    const spanEl = cardEl?.querySelector<HTMLElement>("span") ?? null;
    const groupEl = document.querySelector<HTMLElement>("[data-result-group]");
    const greenEl = document.querySelector<HTMLElement>("[data-result-green]");
    const ownerEl = document.querySelector<HTMLElement>("[data-result-owner]");
    const feltEl = document.querySelector<HTMLElement>("[data-felt]");
    if (cardEl === null || spanEl === null || groupEl === null || greenEl === null || ownerEl === null || feltEl === null) return null;
    const cs = getComputedStyle(cardEl);
    const ss = getComputedStyle(spanEl);
    return {
      text: spanEl.textContent ?? "",
      card: {
        box: box(cardEl),
        clip: { scrollWidth: cardEl.scrollWidth, clientWidth: cardEl.clientWidth, scrollHeight: cardEl.scrollHeight, clientHeight: cardEl.clientHeight },
      },
      span: {
        box: box(spanEl),
        clip: { scrollWidth: spanEl.scrollWidth, clientWidth: spanEl.clientWidth, scrollHeight: spanEl.scrollHeight, clientHeight: spanEl.clientHeight },
        wrap: ss.overflowWrap,
        wordBreak: ss.wordBreak,
      },
      cardWrap: cs.overflowWrap,
      cardOverflow: cs.overflow,
      group: box(groupEl),
      green: box(greenEl),
      owner: box(ownerEl),
      sparkles: [...document.querySelectorAll<HTMLElement>("[data-result-sparkle]")].map((el) => ({ box: box(el), width: el.style.width, height: el.style.height, className: el.className, ariaHidden: el.getAttribute("aria-hidden") })),
      bubbles: [...document.querySelectorAll<HTMLElement>("[data-seat-bubble]")].map((el) => ({ kind: el.getAttribute("data-seat-bubble"), box: box(el), seat: box(el.closest("[data-seat-id]")!), ariaHidden: el.getAttribute("aria-hidden") })),
      felt: box(feltEl),
      seats: [...document.querySelectorAll("ol[aria-label='Seats at the table'] > li")].map(box),
    };
  });
  await Promise.all(pages.map((p) => dismissResult(p)));
  expect(read, `${label} round result frame present`).not.toBeNull();
  const r = read!;
  expect(r.text, `${label} full winning text`).toBe(LONG_WINNER_WORD);
  expect(r.span.wrap, `${label} span overflow-wrap`).toBe("anywhere");
  expect(r.span.wordBreak, `${label} span word-break normal`).toBe("normal");
  expect(r.cardWrap, `${label} card overflow-wrap`).toBe("anywhere");
  expect(r.cardOverflow, `${label} card overflow`).not.toBe("hidden");
  const overlaps = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
    a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const inside = (inner: { left: number; top: number; right: number; bottom: number }, outer: { left: number; top: number; right: number; bottom: number }) =>
    inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
  expect(r.seats, `${label} seats measured`).toHaveLength(n);
  expect(r.card.clip.scrollWidth, `${label} card width clip`).toBeLessThanOrEqual(r.card.clip.clientWidth);
  expect(r.card.clip.scrollHeight, `${label} card height clip`).toBeLessThanOrEqual(r.card.clip.clientHeight);
  expect(r.span.clip.scrollWidth, `${label} span width clip`).toBeLessThanOrEqual(r.span.clip.clientWidth);
  expect(r.span.clip.scrollHeight, `${label} span height clip`).toBeLessThanOrEqual(r.span.clip.clientHeight);
  expect(inside(r.card.box, r.felt), `${label} card inside table box`).toBe(true);
  expect(inside(r.group, r.felt), `${label} result group inside table box`).toBe(true);
  expect(inside(r.green, r.felt), `${label} paired green inside table box`).toBe(true);
  expect(inside(r.owner, r.felt), `${label} owner caption inside table box`).toBe(true);
  expect(Math.abs((r.group.left + r.group.right) / 2 - (r.felt.left + r.felt.right) / 2), `${label} group centred on table x`).toBeLessThanOrEqual(1);
  const gapOf = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
    Math.max(Math.max(b.left - a.right, a.left - b.right), Math.max(b.top - a.bottom, a.top - b.bottom));
  for (const [name, rect] of [["card", r.card.box], ["green", r.green], ["owner", r.owner]] as const) {
    for (const [i, seat] of r.seats.entries()) {
      expect(overlaps(rect, seat), `${label} ${name} clears seat ${i}`).toBe(false);
      expect(gapOf(rect, seat), `${label} ${name} seat ${i} real clearance`).toBeGreaterThanOrEqual(1);
    }
  }
  // Seat result bubbles (+1 and judged) stay inside their own seat and the table box, clear of the result frame pieces.
  expect(r.bubbles.map((b) => b.kind).sort(), `${label} bubble kinds`).toEqual(["judged", "plus"]);
  const bubblePieces = [r.card.box, r.green, r.owner, r.group];
  for (const b of r.bubbles) {
    expect(b.ariaHidden, `${label} ${b.kind} bubble aria-hidden`).toBe("true");
    expect(inside(b.box, r.felt), `${label} ${b.kind} bubble inside table box`).toBe(true);
    expect(inside(b.box, b.seat), `${label} ${b.kind} bubble inside own seat`).toBe(true);
    for (const piece of bubblePieces) expect(overlaps(b.box, piece), `${label} ${b.kind} bubble clears result frame`).toBe(false);
    for (const seat of r.seats) if (!inside(b.box, seat)) expect(overlaps(b.box, seat), `${label} ${b.kind} bubble clears other seats`).toBe(false);
  }
  // Reduced motion draws the 7 static coloured 6 px sparkles in the result DOM with no motion-layer burst nodes.
  expect(r.sparkles, `${label} static sparkles`).toHaveLength(7);
  const seenColours = new Set<string>();
  for (const sp of r.sparkles) {
    expect(sp.width, `${label} sparkle width`).toBe("6px");
    expect(sp.height, `${label} sparkle height`).toBe("6px");
    expect(sp.ariaHidden, `${label} sparkle aria-hidden`).toBe("true");
    const found = BURST_COLOURS.filter((c) => sp.className.split(/\s+/).includes(c));
    expect(found, `${label} sparkle colour`).toHaveLength(1);
    seenColours.add(found[0]!);
    expect(inside(sp.box, r.felt), `${label} sparkle inside table box`).toBe(true);
    for (const [i, seat] of r.seats.entries()) {
      expect(overlaps(sp.box, seat), `${label} sparkle clears seat ${i}`).toBe(false);
      expect(gapOf(sp.box, seat), `${label} sparkle seat ${i} real clearance`).toBeGreaterThanOrEqual(1);
    }
    const sx = (sp.box.left + sp.box.right) / 2;
    const sy = (sp.box.top + sp.box.bottom) / 2;
    const shared = RESULT_SPARKLES[r.sparkles.indexOf(sp)]!;
    expect(Math.abs(sx - (r.card.box.left + (shared.leftPct / 100) * r.card.box.width)), `${label} sparkle ${r.sparkles.indexOf(sp)} static x matches card-box contract`).toBeLessThanOrEqual(1.5);
    expect(Math.abs(sy - (r.card.box.top + (shared.topPct / 100) * r.card.box.height)), `${label} sparkle ${r.sparkles.indexOf(sp)} static y matches card-box contract`).toBeLessThanOrEqual(1.5);
  }
  expect([...seenColours].sort(), `${label} all four colours`).toEqual(["bg-card-green", "bg-card-red", "bg-result-gold", "bg-sparkle-blue"]);
  await expect(judge!.locator("[data-motion='winner-burst'], [data-flight]")).toHaveCount(0, { timeout: 5000 });
  const bursts = await judge!.evaluate(() => (window as unknown as { __dcBursts?: BurstRecord[] }).__dcBursts ?? []);
  expect(bursts, `${label} motion-layer burst nodes`).toHaveLength(7);
  const burstColours = new Set<string>();
  for (const b of bursts) {
    expect([b.width, b.height], `${label} burst size`).toEqual(["6px", "6px"]);
    expect(b.text, `${label} burst text`).toBe("");
    expect(b.inLayer, `${label} burst on aria-hidden layer`).toBe(true);
    expect(b.attrs.filter((a) => /seat|player|owner|submission|card/i.test(a)), `${label} burst attrs`).toEqual([]);
    const found = BURST_COLOURS.filter((c) => b.className.split(/\s+/).includes(c));
    expect(found, `${label} burst colour`).toHaveLength(1);
    burstColours.add(found[0]!);
  }
  expect([...burstColours].sort(), `${label} burst colours`).toEqual(["bg-card-green", "bg-card-red", "bg-result-gold", "bg-sparkle-blue"]);
  // #198 review controls: swap only the span text to the allowed wide/emoji and ordinary multi-word cases and measure the
  // real box. Restore the real winning text before screenshots and axe.
  const control = (text: string) =>
    judge!.evaluate((value) => {
      const box = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      };
      const cardEl = document.querySelector<HTMLElement>("[data-result-card]");
      const spanEl = cardEl?.querySelector<HTMLElement>("span") ?? null;
      if (cardEl === null || spanEl === null) return null;
      spanEl.textContent = value;
      const ss = getComputedStyle(spanEl);
      const wordRects: number[] = [];
      const node = spanEl.firstChild;
      if (node !== null) {
        for (const match of value.matchAll(/\S+/g)) {
          const start = match.index ?? 0;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + match[0].length);
          wordRects.push(range.getClientRects().length);
        }
      }
      return {
        text: spanEl.textContent ?? "",
        wrap: ss.overflowWrap,
        wordBreak: ss.wordBreak,
        card: { scrollWidth: cardEl.scrollWidth, clientWidth: cardEl.clientWidth, scrollHeight: cardEl.scrollHeight, clientHeight: cardEl.clientHeight },
        span: { scrollWidth: spanEl.scrollWidth, clientWidth: spanEl.clientWidth, scrollHeight: spanEl.scrollHeight, clientHeight: spanEl.clientHeight },
        cardBox: box(cardEl),
        spanBox: box(spanEl),
        wordRects,
      };
    }, text);
  const emoji = await control(WIDE_WINNER_WORD);
  expect(emoji, `${label} emoji control present`).not.toBeNull();
  expect(emoji!.text).toBe(WIDE_WINNER_WORD);
  expect(emoji!.wrap, `${label} emoji overflow-wrap`).toBe("anywhere");
  expect(emoji!.card.scrollWidth, `${label} emoji card width clip`).toBeLessThanOrEqual(emoji!.card.clientWidth);
  expect(emoji!.card.scrollHeight, `${label} emoji card height clip`).toBeLessThanOrEqual(emoji!.card.clientHeight);
  expect(emoji!.span.scrollWidth, `${label} emoji span width clip`).toBeLessThanOrEqual(emoji!.span.clientWidth);
  expect(emoji!.spanBox.left, `${label} emoji span inside card left`).toBeGreaterThanOrEqual(emoji!.cardBox.left);
  expect(emoji!.spanBox.right, `${label} emoji span inside card right`).toBeLessThanOrEqual(emoji!.cardBox.right);
  expect(emoji!.spanBox.top, `${label} emoji span inside card top`).toBeGreaterThanOrEqual(emoji!.cardBox.top);
  expect(emoji!.spanBox.bottom, `${label} emoji span inside card bottom`).toBeLessThanOrEqual(emoji!.cardBox.bottom);
  const ordinary = await control(ORDINARY_WINNER_WORD);
  expect(ordinary, `${label} ordinary control present`).not.toBeNull();
  expect(ordinary!.text).toBe(ORDINARY_WINNER_WORD);
  expect(ordinary!.wrap, `${label} ordinary overflow-wrap`).toBe("anywhere");
  expect(ordinary!.wordBreak, `${label} ordinary word-break normal`).toBe("normal");
  expect(ordinary!.wordRects.every((count) => count === 1), `${label} ordinary words stay whole`).toBe(true);
  expect(ordinary!.card.scrollWidth, `${label} ordinary card width clip`).toBeLessThanOrEqual(ordinary!.card.clientWidth);
  expect(ordinary!.card.scrollHeight, `${label} ordinary card height clip`).toBeLessThanOrEqual(ordinary!.card.clientHeight);
  expect(ordinary!.span.scrollWidth, `${label} ordinary span width clip`).toBeLessThanOrEqual(ordinary!.span.clientWidth);
  await judge!.evaluate((value) => {
    const spanEl = document.querySelector<HTMLElement>("[data-result-card] span");
    if (spanEl !== null) spanEl.textContent = value;
  }, LONG_WINNER_WORD);
  await expect(winner).toContainText(LONG_WINNER_WORD);
  for (const scheme of ["light", "dark"] as const) {
    await judge!.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const shot = testInfo.outputPath(`round-result-${n}-${scheme}-${viewport ? `${viewport.width}x${viewport.height}` : "desktop"}.png`);
    await judge!.screenshot({ path: shot });
    await testInfo.attach(`round result frame ${label} ${scheme}`, { path: shot, contentType: "image/png" });
    const closeup = testInfo.outputPath(`round-result-${n}-${scheme}-closeup.png`);
    await judge!.locator("[data-result-group]").screenshot({ path: closeup });
    await testInfo.attach(`round result frame ${label} ${scheme} close-up`, { path: closeup, contentType: "image/png" });
  }
  await judge!.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  await scan(judge!, `round result frame ${label}`);
}

test("round result frame at 390x844 for N=4 full with lift, sparkles, seat states, screenshots and axe (#226)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await assertRoundResultFrame(page, device, 4, testInfo, { width: 390, height: 844 });
});

test("round result frame at 390x844 for N=6 compact with lift, sparkles, seat states, screenshots and axe (#226)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await assertRoundResultFrame(page, device, 6, testInfo, { width: 390, height: 844 });
});

test("round result frame at 360x640 for N=3 full checks 2 px clearances in the browser with bubbles, screenshots and axe (#226)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins the layout box to 360 px");
  test.slow();
  test.setTimeout(300_000);
  await assertRoundResultFrame(page, device, 3, testInfo, { width: 360, height: 640 });
});

test("round result frame on the desktop project at N=4 with lift, sparkles, seat states, screenshots and axe (#226)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "desktop 1280x720 project viewport");
  test.slow();
  test.setTimeout(300_000);
  await assertRoundResultFrame(page, device, 4, testInfo, null);
});

// #212 AV2 (LLD 7 section 7.1a): the six avatar shapes, rendered by the real `Avatar` into the running app page at both tile
// sizes (40 px full seat, 32 px compact seat) in light and dark, attached as PNGs for the human eye (no pixel diff), plus axe.
// Needs no game: the markup comes from the component itself, so the shapes and palettes are the shipped ones.
test("the six avatar shapes read at both tile sizes in light and dark, with screenshots and axe (#212)", async ({ page }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the fixed-size avatar markup and fills are viewport-neutral; no layout depends on the project viewport");
  const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const react = web("react") as { createElement: (type: unknown, props: object) => unknown };
  const server = web("react-dom/server") as { renderToStaticMarkup: (el: unknown) => string };
  // One id per shape, found by scanning the real `spriteFor`, so the page shows each of the six silhouettes.
  const ids = new Map<Shape, string>();
  for (let i = 0; ids.size < SHAPES.length && i < 10_000; i++) {
    const id = `p_${i.toString(36).padStart(8, "a")}`;
    const { shape } = spriteFor(id);
    if (!ids.has(shape)) ids.set(shape, id);
  }
  expect(ids.size).toBe(SHAPES.length);
  const rowOf = (size: number) => SHAPES.map((shape) => server.renderToStaticMarkup(react.createElement(Avatar, { id: ids.get(shape)!, size, state: { expression: "neutral", oneShot: null, loop: "still", pose: "idle" } }))).join("");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.evaluate(({ full, compact }) => {
    const host = document.createElement("div");
    host.id = "av2";
    host.className = "bg-seat";
    host.style.cssText = "position:fixed;top:0;left:0;z-index:9999;padding:8px;display:flex;flex-direction:column;gap:8px";
    for (const html of [full, compact]) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:8px;align-items:flex-end";
      row.innerHTML = html;
      host.append(row);
    }
    document.body.append(host);
  }, { full: rowOf(40), compact: rowOf(32) });
  const host = page.locator("#av2");
  await expect(host.locator("[data-avatar]")).toHaveCount(SHAPES.length * 2);
  for (const shape of SHAPES) await expect(host.locator(`[data-avatar="${shape}"]`)).toHaveCount(2);
  for (const size of [40, 32]) expect(await host.locator("[data-avatar]").evaluateAll((els, s) => els.filter((e) => e.getBoundingClientRect().width === s).length, size), `tiles at ${size} px`).toBe(SHAPES.length);
  // Hair, skin and shirt are three separate fills on every tile (plus the background and the ink).
  expect(await host.locator("[data-avatar]").evaluateAll((els) => els.map((e) => new Set([...e.querySelectorAll("svg > rect")].map((r) => r.getAttribute("fill"))).size)), "distinct fills per tile").toEqual(Array(SHAPES.length * 2).fill(5));
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    const shot = testInfo.outputPath(`avatars-${scheme}.png`);
    await host.screenshot({ path: shot });
    await testInfo.attach(`six avatar shapes at 40 px and 32 px, ${scheme}`, { path: shot, contentType: "image/png" });
    await host.evaluate((el) => { el.style.zoom = "4"; });
    const big = testInfo.outputPath(`avatars-${scheme}-4x.png`);
    await host.screenshot({ path: big });
    await testInfo.attach(`six avatar shapes at 40 px and 32 px, ${scheme}, magnified 4x`, { path: big, contentType: "image/png" });
    await host.evaluate((el) => { el.style.zoom = ""; });
  }
  await scan(page, "avatar shapes at both tile sizes");
});

// #222 (LLD 7 sections 7.1a Judge and Two densities, 11.2): the viewer/judge ring is the animated avatar tile's own 2 px
// border, so it moves with the sprite, at both densities. Computed colours are read under reduced motion; the animation
// target is checked in normal motion by a separate case below. Written red at the base (the ring was a ::after pseudo-element
// on [data-seat-tile] and the compact plate carried an outer ring and coloured border); Chromium is the slice gate.
type RingRead = {
  tokens: { viewer: string; judge: string; frame: string; muted: string };
  seats: Array<{
    viewer: boolean;
    spotlight: boolean;
    density: string;
    avatarBorder: string;
    avatarBorderWidth: string;
    avatarClasses: string[];
    tileAfterContent: string;
    tileAfterShadow: string;
    tileClasses: string[];
    liBorder: string;
    liClasses: string[];
  }>;
};

async function readAvatarRings(p: Page): Promise<RingRead> {
  return p.evaluate(() => {
    const resolved = (token: string): string => {
      const probe = document.createElement("span");
      probe.style.color = `var(--color-${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const seats = [...document.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li[data-seat]")];
    return {
      tokens: { viewer: resolved("ring-v"), judge: resolved("ring-j"), frame: resolved("tile-frame"), muted: resolved("muted") },
      seats: seats.map((li) => {
        const avatar = li.querySelector<HTMLElement>("[data-avatar]")!;
        const tile = li.querySelector<HTMLElement>("[data-seat-tile]")!;
        const avatarStyle = getComputedStyle(avatar);
        const tileAfter = getComputedStyle(tile, "::after");
        return {
          viewer: li.hasAttribute("data-viewer"),
          spotlight: li.getAttribute("data-spotlight") === "judge",
          density: li.dataset["density"] ?? "",
          avatarBorder: avatarStyle.borderTopColor,
          avatarBorderWidth: avatarStyle.borderTopWidth,
          avatarClasses: avatar.className.split(/\s+/),
          tileAfterContent: tileAfter.content,
          tileAfterShadow: tileAfter.boxShadow,
          tileClasses: tile.className.split(/\s+/),
          liBorder: getComputedStyle(li).borderTopColor,
          liClasses: li.className.split(/\s+/),
        };
      }),
    };
  });
}

function expectAvatarRings(read: RingRead, density: "full" | "compact", label: string): void {
  expect(read.seats.length, `${label} seats`).toBeGreaterThanOrEqual(density === "full" ? 3 : 6);
  let viewers = 0;
  let judges = 0;
  let ordinary = 0;
  for (const seat of read.seats) {
    expect(seat.density, `${label} density`).toBe(density);
    expect(seat.avatarBorderWidth, `${label} border width`).toBe("2px");
    for (const banned of ["ring-v", "ring-j", "ring-2", "ring-focus", "ring-fg", "border-ring-v", "border-ring-j"]) {
      expect(seat.tileClasses, `${label} tile ${banned}`).not.toContain(banned);
      expect(seat.liClasses, `${label} plate ${banned}`).not.toContain(banned);
    }
    expect(seat.tileAfterContent, `${label} tile ::after content`).toBe("none");
    expect(seat.tileAfterShadow, `${label} tile ::after box-shadow`).toBe("none");
    if (seat.viewer) {
      viewers++;
      expect(seat.avatarClasses, `${label} viewer class`).toContain("border-ring-v");
      expect(seat.avatarClasses, `${label} viewer frame`).not.toContain("border-tile-frame");
      expect(seat.avatarBorder, `${label} viewer border`).toBe(read.tokens.viewer);
    } else if (seat.spotlight) {
      judges++;
      expect(seat.avatarClasses, `${label} judge class`).toContain("border-ring-j");
      expect(seat.avatarClasses, `${label} judge frame`).not.toContain("border-tile-frame");
      expect(seat.avatarBorder, `${label} judge border`).toBe(read.tokens.judge);
    } else {
      ordinary++;
      expect(seat.avatarClasses, `${label} ordinary class`).toContain("border-tile-frame");
      expect(seat.avatarClasses, `${label} ordinary viewer ring`).not.toContain("border-ring-v");
      expect(seat.avatarClasses, `${label} ordinary judge ring`).not.toContain("border-ring-j");
      expect(seat.avatarBorder, `${label} ordinary border`).toBe(read.tokens.frame);
    }
    if (density === "compact") {
      expect(seat.liClasses, `${label} compact plate border-muted`).toContain("border-muted");
      for (const banned of ["border-focus", "border-fg"]) expect(seat.liClasses, `${label} compact plate ${banned}`).not.toContain(banned);
      expect(seat.liBorder, `${label} compact plate border colour`).toBe(read.tokens.muted);
    }
  }
  expect([label, viewers, judges], `${label} one viewer and one judge`).toEqual([label, 1, 1]);
  expect(ordinary, `${label} ordinary seats`).toBeGreaterThan(0);
}

async function checkAvatarRingDensity(
  page: Page,
  device: () => Promise<Page>,
  n: 4 | 6,
  viewport: { width: number; height: number },
): Promise<void> {
  const { others } = await reachJudging(page, device, n, viewport);
  const viewer = others[0]!;
  await viewer.emulateMedia({ reducedMotion: "reduce" });
  await settled(viewer);
  for (const scheme of ["light", "dark"] as const) {
    await viewer.evaluate((theme) => { document.documentElement.dataset["theme"] = theme; }, scheme);
    expectAvatarRings(await readAvatarRings(viewer), n === 4 ? "full" : "compact", `N=${n} ${scheme}`);
  }
  await viewer.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  await scan(viewer, `avatar ring borders N=${n}`);
}

test("R2 avatar ring border at full density in light and dark with axe (#222)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the avatar ring border is measured at 390x844 on the phone project");
  test.slow();
  test.setTimeout(300_000);
  await checkAvatarRingDensity(page, device, 4, { width: 390, height: 844 });
});

test("R2 avatar ring border at compact density in light and dark with axe (#222)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the avatar ring border is measured at 390x844 on the phone project");
  test.slow();
  test.setTimeout(300_000);
  await checkAvatarRingDensity(page, device, 6, { width: 390, height: 844 });
});

async function reachAvatarLobby(p: Page, device: () => Promise<Page>, n: 4 | 6): Promise<void> {
  const viewport = { width: 390, height: 844 };
  await p.setViewportSize(viewport);
  await signInAsHost(p);
  const game = await createGame(p, "Maya", { target: 2 });
  for (let i = 1; i < n; i++) {
    const other = await device();
    await other.setViewportSize(viewport);
    await joinByCode(other, game.code, `P${i}`);
  }
  await expectPlayers(p, ["Maya", ...Array.from({ length: n - 1 }, (_, i) => `P${i + 1}`)]);
}

async function checkAnimatedRingTarget(p: Page, n: 4 | 6, label: string): Promise<void> {
  await expect(p.locator("ol[aria-label='Seats at the table'] > li[data-seat]")).toHaveCount(n, { timeout: 30_000 });
  await expect
    .poll(() => p.evaluate(() => {
      const avatars = [...document.querySelectorAll<HTMLElement>("[data-avatar]")];
      return avatars.length > 0 && avatars.every((el) => el.getAnimations().length > 0);
    }), { timeout: 10_000 })
    .toBe(true);
  const read = await p.evaluate(() => {
    const resolved = (token: string): string => {
      const probe = document.createElement("span");
      probe.style.color = `var(--color-${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const seats = [...document.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li[data-seat]")];
    return {
      tokens: { viewer: resolved("ring-v"), frame: resolved("tile-frame") },
      seats: seats.map((li) => {
        const avatar = li.querySelector<HTMLElement>("[data-avatar]")!;
        return {
          viewer: li.hasAttribute("data-viewer"),
          classes: avatar.className.split(/\s+/),
          loop: avatar.getAttribute("data-loop"),
          border: getComputedStyle(avatar).borderTopColor,
          animations: avatar.getAnimations().map((animation) => animation.effect instanceof KeyframeEffect && animation.effect.target === avatar),
        };
      }),
    };
  });
  const loopClassFor: Record<string, RegExp> = {
    idle: /^avatar-idle$/,
    writing: /^avatar-writing$/,
    thinking: /^avatar-think$/,
    bored: /^avatar-bored-.+$/,
    impatient: /^avatar-impatient$/,
    toss: /^avatar-toss$/,
  };
  const animatedLoop = /^avatar-(idle|writing|think|bored-.+|impatient|toss)$/;
  let viewers = 0;
  let ordinary = 0;
  for (const seat of read.seats) {
    const loopClasses = seat.classes.filter((c) => animatedLoop.test(c));
    expect(loopClasses.length, `${label} animated loop class (${seat.loop}: ${seat.classes.join(" ")})`).toBe(1);
    if (seat.loop !== null && seat.loop in loopClassFor) {
      expect(loopClasses[0], `${label} loop class matches data-loop=${seat.loop}`).toMatch(loopClassFor[seat.loop]!);
    }
    expect(seat.classes, `${label} tile class`).toContain("avatar-tile");
    expect(seat.animations.length, `${label} animations`).toBeGreaterThan(0);
    expect(seat.animations.every(Boolean), `${label} animation target is the avatar`).toBe(true);
    if (seat.viewer) {
      viewers++;
      expect(seat.classes, `${label} viewer ring`).toContain("border-ring-v");
      expect(seat.border, `${label} viewer border`).toBe(read.tokens.viewer);
    } else {
      ordinary++;
      expect(seat.classes, `${label} ordinary frame`).toContain("border-tile-frame");
      expect(seat.border, `${label} ordinary border`).toBe(read.tokens.frame);
    }
  }
  expect([label, viewers > 0, ordinary > 0], `${label} viewer and ordinary seats`).toEqual([label, true, true]);
}

test("R2 the avatar ring border moves with the animated avatar at both densities (#222)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the animated avatar ring target is measured at 390x844 on the phone project");
  test.slow();
  test.setTimeout(300_000);
  await reachAvatarLobby(page, device, 4);
  await checkAnimatedRingTarget(page, 4, "full N=4");
  const compactHost = await device();
  await reachAvatarLobby(compactHost, device, 6);
  await checkAnimatedRingTarget(compactHost, 6, "compact N=6");
});

// #241 (LLD 7 section 7.1a): round 1's winning card clears RESULT_TOAST_MS after it is first drawn, so the round 2 hand screen at
// 390x844 shows the new green card over an empty pool. Written red at the base (the card stayed until the first play).
test("round 2 at 390x844 shows only the new green card over an empty pool (#241)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(300_000);
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 2 });
  const ana = await device();
  const sam = await device();
  for (const [p, name] of [[ana, "Ana"], [sam, "Sam"]] as const) await joinByCode(p, game.code, name);
  const pages = [page, ana, sam];
  for (const p of pages) await p.setViewportSize({ width: 390, height: 844 });
  await expectPlayers(page, ["Maya", "Ana", "Sam"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  for (const p of pages) {
    if (!(await p.locator('[data-screen="hand"]').isVisible().catch(() => false))) continue;
    await p.locator('[data-screen="hand"] [role="radio"]').first().click();
    await p.getByRole("button", { name: /^Play "/ }).click();
    await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
  }
  let judge: Page | undefined;
  await expect
    .poll(async () => {
      for (const p of pages) if (await p.locator('[data-screen="judgeReveal"]').isVisible().catch(() => false)) return (judge = p), true;
      return false;
    }, { timeout: 30_000 })
    .toBe(true);
  const card = judge!.locator('[data-screen="judgeReveal"] [role="radio"]').first();
  await expect(card).toBeEnabled({ timeout: 30_000 });
  await card.click();
  const pick = judge!.getByRole("button", { name: /^Pick "/ });
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  await pick.click();
  await expect(judge!.locator("[data-result-card]")).toBeVisible({ timeout: 30_000 });
  // Round 2 begins: every seat shows the new green card and, once the 3 s window has passed, no winning card and no pool card.
  for (const p of pages) {
    await expect(p.locator("[data-felt-green]")).toBeVisible({ timeout: 30_000 });
    await expect(p.locator("[data-result-card]")).toHaveCount(0, { timeout: 15_000 });
    await expect(p.locator("[data-layer='result']")).toHaveAttribute("data-active", "false");
    await expect(p.locator("[data-pool-card]")).toHaveCount(0);
  }
});

// #230 M5 (LLD 7 section 7.1a): 390x844 N=4 with the viewer (host) also Leader and Judge in one round. The host's unique
// public pitch lets the judge pick her card in every round she does not judge, so she stays the top scorer and reaches
// Judge+Leader+Host on her next turn (at most round 5; target 10 so the game stays live regardless of the random first
// judge). One non-judge plays so the played marker is on a seat during SUBMITTING. Then: all three chips
// visible on the one full seat and clear of the felt's 4 px edge border, judge caption "Judging", played marker on both
// densities' shared condition (outline ring-v layer + visible check), viewer plate computed bg-seat-you + fg, #222 avatar
// rings intact, no sideways scroll, light/dark screenshots and axe in both schemes.
test("M5 N=4 Judge+Leader+Host chip clearance, Judging caption, played marker and viewer tint at 390x844 in light and dark (#230)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the test pins every page to 390x844");
  test.slow();
  test.setTimeout(420_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAsHost(page);
  const game = await createGame(page, "Maya", { target: 10 });
  const others: Page[] = [];
  for (const name of ["Ana", "Sam", "Lee"]) {
    const p = await device();
    await joinByCode(p, game.code, name);
    others.push(p);
  }
  const pages = [page, ...others];
  for (const p of pages) await p.setViewportSize({ width: 390, height: 844 });
  await expectPlayers(page, ["Maya", "Ana", "Sam", "Lee"]);
  await page.getByRole("button", { name: "Start game" }).click();
  for (const p of pages) await writeCards(p);
  for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });

  let targetReached = false;
  for (let round = 1; round <= 6 && !targetReached; round++) {
    let judge: Page | undefined;
    for (const p of pages) if (await p.locator('[data-screen="judgeWait"]').isVisible().catch(() => false)) { judge = p; break; }
    expect(judge, `round ${round} judge`).toBeDefined();
    const judgePage = judge!;
    if (judgePage === page) {
      // Host judges: she already leads only if her score is non-zero and no other seat is above her (ties still earn Leader).
      const seatScores = await page.locator("ol[aria-label='Seats at the table'] > li[data-seat]").evaluateAll((seats) =>
        seats.map((li) => ({
          viewer: li.hasAttribute("data-viewer"),
          score: Number((li.querySelector("[data-score]")?.textContent ?? "").replace(/\D/g, "")),
        })),
      );
      const hostScore = seatScores.find((s) => s.viewer)?.score ?? 0;
      const top = Math.max(...seatScores.map((s) => s.score));
      if (hostScore > 0 && hostScore === top) {
        targetReached = true;
        break;
      }
    }
    // The host's card wins every round she does not judge, so she stays the top scorer into her next judging turn.
    const pickHost = judgePage !== page;
    for (const p of pages) {
      if (p === judgePage) continue;
      await expect(p.locator('[data-screen="hand"]')).toBeVisible({ timeout: 30_000 });
      await p.locator('[data-screen="hand"] [role="radio"]').first().click();
      if (p === page && pickHost) await p.getByLabel(/^pitch/i).fill("host pick");
      await p.getByRole("button", { name: /^Play "/ }).click();
      await expect(p.locator('[data-screen="hand"]')).toBeHidden({ timeout: 30_000 });
    }
    await expect(judgePage.locator('[data-screen="judgeReveal"]')).toBeVisible({ timeout: 30_000 });
    const rows = judgePage.locator('[data-screen="judgeReveal"] [role="radio"]');
    await expect(rows).toHaveCount(3);
    // The reveal is anonymous: the host's own unique pitch is the sibling [data-pitch] quote beside its radio, so the
    // judge picks the row whose quote reads "host pick" and can make Maya the Leader.
    const hostPick = judgePage.locator('[data-screen="judgeReveal"] [data-pitch]').filter({ hasText: "host pick" });
    if (pickHost) await expect(hostPick).toHaveCount(1);
    const card = pickHost ? hostPick.locator("..").locator('[role="radio"]') : rows.first();
    if (pickHost) await expect(card).toHaveCount(1);
    await expect(card).toBeEnabled({ timeout: 30_000 });
    await card.click();
    const pick = judgePage.getByRole("button", { name: /^Pick "/ });
    await expect(pick).toBeEnabled({ timeout: 30_000 });
    await pick.click();
    for (const p of pages) {
      await expect(p.locator("[data-result]")).toBeVisible({ timeout: 30_000 });
      await dismissResult(p);
    }
    for (const p of pages) await expect(p.locator('[data-screen="hand"], [data-screen="judgeWait"]')).toBeVisible({ timeout: 30_000 });
  }
  expect(targetReached, "host became judge while leading within 6 rounds").toBe(true);

  // The host (viewer) is the judge this round; one non-judge plays so the round stays SUBMITTING and shows the played marker.
  const actor = others[0]!;
  await expect(actor.locator('[data-screen="hand"]')).toBeVisible({ timeout: 30_000 });
  await actor.locator('[data-screen="hand"] [role="radio"]').first().click();
  await actor.getByRole("button", { name: /^Play "/ }).click();
  await expect(actor.locator('[data-screen="submitted"]')).toBeVisible({ timeout: 30_000 });
  // Wait for the host's view to receive the submission: the actor's submitted screen and the seat count (already 4) do not
  // prove the host got the new view, and readScheme reads r.played from the host DOM.
  await expect(page.locator("ol[aria-label='Seats at the table'] [data-seat] [data-outline]")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("ol[aria-label='Seats at the table'] [data-seat] [data-caption]").filter({ hasText: /^✓ Played$/ })).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("[data-seat][data-density='full']")).toHaveCount(4);
  await settled(page);

  const readScheme = (theme: "light" | "dark") =>
    page.evaluate((scheme) => {
      document.documentElement.dataset["theme"] = scheme;
      const resolved = (token: string): string => {
        const probe = document.createElement("span");
        probe.style.color = `var(--color-${token})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const rectOf = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      };
      const host = document.querySelector<HTMLElement>("ol[aria-label='Seats at the table'] > li[data-viewer]");
      const seats = [...document.querySelectorAll<HTMLElement>("ol[aria-label='Seats at the table'] > li[data-seat]")];
      const felt = document.querySelector<HTMLElement>("[data-felt]")!;
      if (host === null) return null;
      const plate = host.querySelector<HTMLElement>("[data-seat-name]")!.parentElement!;
      const score = host.querySelector<HTMLElement>("[data-score]")!;
      const avatar = host.querySelector<HTMLElement>("[data-avatar]")!;
      const tile = host.querySelector<HTMLElement>("[data-seat-tile]")!;
      const badges = [...host.querySelectorAll<HTMLElement>("[data-badge]")].map((b) => ({
        kind: b.getAttribute("data-badge") ?? "",
        text: b.textContent ?? "",
        box: rectOf(b),
      }));
      const played = seats.filter((li) => li.querySelector("[data-outline]") !== null);
      const playedInfo = played.map((li) => {
        const outline = li.querySelector<HTMLElement>("[data-outline]")!;
        const playedAvatar = li.querySelector<HTMLElement>("[data-avatar]")!;
        return {
          density: li.dataset["density"] ?? "",
          isViewer: li.hasAttribute("data-viewer"),
          outlineClasses: outline.className.split(/\s+/),
          outlineShadow: getComputedStyle(outline).boxShadow,
          outlineBox: rectOf(outline),
          tileContainsOutline: li.querySelector<HTMLElement>("[data-seat-tile]")!.contains(outline),
          avatarClasses: playedAvatar.className.split(/\s+/),
          caption: li.querySelector<HTMLElement>("[data-caption]")?.textContent ?? "",
          glyph: li.querySelector<HTMLElement>("[data-caption] span[aria-hidden='true']")?.textContent ?? "",
        };
      });
      return {
        tokens: { seatYou: resolved("seat-you"), fg: resolved("fg"), ringV: resolved("ring-v"), seat: resolved("seat"), frame: resolved("tile-frame") },
        felt: rectOf(felt),
        host: {
          box: rectOf(host),
          badges,
          caption: host.querySelector<HTMLElement>("[data-caption]")?.textContent ?? "",
          plateClasses: plate.className.split(/\s+/),
          plateBg: getComputedStyle(plate).backgroundColor,
          plateColor: getComputedStyle(plate).color,
          scoreClasses: score.className.split(/\s+/),
          scoreColor: getComputedStyle(score).color,
          avatarClasses: avatar.className.split(/\s+/),
          avatarBorder: getComputedStyle(avatar).borderTopColor,
          tileClasses: tile.className.split(/\s+/),
          spotlight: host.getAttribute("data-spotlight"),
        },
        played: playedInfo,
        seatCount: seats.length,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    }, theme);

  for (const scheme of ["light", "dark"] as const) {
    const read = await readScheme(scheme);
    expect(read, `${scheme} host seat`).not.toBeNull();
    const r = read!;
    expect(r.seatCount, `${scheme} N=4 seats`).toBe(4);
    expect(r.scrollWidth, `${scheme} no sideways scroll`).toBeLessThanOrEqual(r.innerWidth);
    const hostBadges = [...r.host.badges].sort((a, b) => a.kind.localeCompare(b.kind));
    expect(hostBadges.map((b) => [b.kind, b.text]), `${scheme} Judge, Leader and Host chips`).toEqual([
      ["host", "Host"], ["judge", "Judge"], ["leader", "Leader"],
    ]);
    for (const badge of hostBadges) expect(badge.box.width > 0 && badge.box.height > 0, `${scheme} ${badge.kind} chip visible`).toBe(true);
    // #230 M4/M5: the two-row badge block clears the felt's 4 px edge border (the inner edge at felt bottom - 4) at 390x844 N=4.
    const chipsBottom = Math.max(...hostBadges.map((b) => b.box.bottom));
    const feltInnerEdge = r.felt.bottom - 4;
    expect(chipsBottom, `${scheme} chips clear the felt rim (chips ${chipsBottom}, edge ${feltInnerEdge})`).toBeLessThanOrEqual(feltInnerEdge - 0.5);
    expect(feltInnerEdge - chipsBottom, `${scheme} chip clearance`).toBeGreaterThanOrEqual(4.5);
    expect(r.host.box.width, `${scheme} outer seat width`).toBeLessThanOrEqual(80.5);
    expect(r.host.box.height, `${scheme} outer seat height`).toBeCloseTo(120, 0);
    expect(r.host.spotlight, `${scheme} viewer judge spotlight`).toBe("judge");
    expect(r.host.caption, `${scheme} judge caption`).toBe("Judging");
    // Viewer plate tint (M3): scheme-aware background and fg text on plate and score.
    expect(r.host.plateClasses, `${scheme} viewer plate tint`).toContain("bg-seat-you");
    expect(r.host.plateClasses, `${scheme} viewer plate text`).toContain("text-fg");
    expect(r.host.plateBg, `${scheme} computed seat-you`).toBe(r.tokens.seatYou);
    expect(r.host.plateColor, `${scheme} computed fg`).toBe(r.tokens.fg);
    expect(r.host.scoreClasses, `${scheme} score fg`).toContain("text-fg");
    expect(r.host.scoreClasses, `${scheme} score not muted`).not.toContain("text-muted");
    expect(r.host.scoreColor, `${scheme} score colour`).toBe(r.tokens.fg);
    // #222 rings unchanged: viewer wins on the judge seat's avatar border; the tile wrapper has no ring class.
    expect(r.host.avatarClasses, `${scheme} viewer avatar ring`).toContain("border-ring-v");
    expect(r.host.avatarClasses, `${scheme} viewer avatar not judge ring`).not.toContain("border-ring-j");
    expect(r.host.avatarBorder, `${scheme} viewer border colour`).toBe(r.tokens.ringV);
    expect(r.host.tileClasses, `${scheme} tile wrapper no ring`).not.toContain("ring-v");
    expect(r.host.tileClasses, `${scheme} tile wrapper no wrapper ring`).not.toContain("ring-2");
    // Played marker at full density (M2): one separate tile outline layer with ring-v and a visible check glyph.
    expect(r.played, `${scheme} played seats`).toHaveLength(1);
    const played = r.played[0]!;
    expect(played.density, `${scheme} played density`).toBe("full");
    expect(played.isViewer, `${scheme} played is not the host`).toBe(false);
    expect(played.tileContainsOutline, `${scheme} outline in tile layer`).toBe(true);
    expect(played.outlineClasses, `${scheme} outline ring-v`).toContain("ring-v");
    expect(played.outlineClasses, `${scheme} outline ring width`).toContain("ring-2");
    expect(played.outlineClasses, `${scheme} outline not ring-fg`).not.toContain("ring-fg");
    expect(played.outlineShadow, `${scheme} outline painted`).not.toBe("none");
    expect(played.avatarClasses, `${scheme} played avatar keeps tile frame`).toContain("border-tile-frame");
    expect(played.avatarClasses, `${scheme} played outline not on avatar border`).not.toContain("ring-v");
    expect(played.caption, `${scheme} played caption`).toBe("✓ Played");
    expect(played.glyph, `${scheme} played visible glyph`).toBe("✓ ");
    const shot = testInfo.outputPath(`seat-status-${scheme}-390x844.png`);
    await page.screenshot({ path: shot });
    await testInfo.attach(`seat status N=4 ${scheme} at 390x844`, { path: shot, contentType: "image/png" });
  }
  await page.evaluate(() => { delete document.documentElement.dataset["theme"]; });
  await scan(page, "seat status N=4 at 390x844");
});
