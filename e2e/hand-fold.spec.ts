import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { ADULT_RED } from "../packages/engine/src/content/adult";
import { FAMILY_RED } from "../packages/engine/src/content/family";
import { fitFontPx } from "../apps/web/src/table/slots";
import { CONFIRM_BAR, expectAboveConfirmBar, PHONE, reachHand } from "./support/fold";

// #202 (LLD 7 sections 7.1a, 7.3 and 11.2): the hand is one compact row of cards that scrolls sideways inside itself, under
// the table and above the sticky confirm bar. The fold is a phone measure at 390x844, so the spec runs on the Pixel project
// only (the desktop project would repeat the same viewport without touch).
test.slow();
test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "pixel", "the fold is measured on the phone project"));

const ROW = '[data-screen="hand"] [role="radiogroup"]';
const DOCK = "[data-pitch-dock]";
const CARDS = `${ROW} [role="radio"]`;
/** The selected card's raise (`-translate-y-1`, already in its box) leaves this much outline outside the box: 3 px plus a 2 px offset. */
const OUTLINE = 5;
/** A compact hand card's width (`w-36`). */
const CARD_WIDTH = 144;

type Box = { top: number; bottom: number; left: number; right: number };
const clientBox = (row: Locator): Promise<Box> => row.evaluate((el) => {
  const box = el.getBoundingClientRect();
  return { top: box.top + el.clientTop, bottom: box.top + el.clientTop + el.clientHeight, left: box.left + el.clientLeft, right: box.left + el.clientLeft + el.clientWidth };
});
const boxOf = (el: Locator): Promise<Box> => el.evaluate((e) => {
  const box = e.getBoundingClientRect();
  return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
});

/** E2/E3: scroll the page so the row's bottom meets the confirm bar's top (or the page top, if the row is already above it). */
async function scrollRowToBar(page: Page): Promise<void> {
  await page.evaluate(({ row, bar }) => {
    window.scrollTo(0, 0);
    const delta = document.querySelector(row)!.getBoundingClientRect().bottom - document.querySelector(bar)!.getBoundingClientRect().top;
    if (delta > 0) window.scrollBy(0, delta);
  }, { row: ROW, bar: CONFIRM_BAR });
}

/** E4: scroll the page so the hand row's bottom sits clear above the sticky confirm region (dock plus Play), #237. */
async function scrollRowClearOfRegion(page: Page): Promise<void> {
  await page.evaluate(({ row, region }) => {
    window.scrollTo(0, 0);
    const delta = document.querySelector(row)!.getBoundingClientRect().bottom - document.querySelector(region)!.getBoundingClientRect().top;
    if (delta > 0) window.scrollBy(0, delta);
  }, { row: ROW, region: "[data-confirm-region]" });
}

test("E1-E4 at 390x844 with Pitch on, the seven cards are one row that scrolls inside itself, each reachable above the bar", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  const p = players[0]!;
  await p.evaluate(() => window.scrollTo(0, 0));
  const row = p.locator(ROW);
  const cards = p.locator(CARDS);
  await expect(cards).toHaveCount(7);
  await expect(p.getByLabel(/^pitch/i)).toBeVisible();

  // E1: one row (every top within 1 px), 44 px targets, and the page itself never scrolls sideways.
  const boxes = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((b) => ({ top: b.top, height: b.height })));
  const tops = boxes.map((b) => b.top);
  expect(Math.max(...tops) - Math.min(...tops), `card tops ${tops.map(Math.round).join(", ")}`).toBeLessThanOrEqual(1);
  for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44);
  expect(await p.evaluate(() => document.scrollingElement!.scrollWidth), "page scroll width").toBeLessThanOrEqual(PHONE.width);
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth), "the row scrolls sideways inside itself").toBe(true);
  // Compact cards are 144 px (`w-36`), so more than two show across the row, never one full-width card per row width.
  const rowWidth = await row.evaluate((el) => el.clientWidth);
  for (const w of await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))) {
    expect(w, "card width").toBeLessThanOrEqual(CARD_WIDTH + 0.5);
    expect(w, "card width").toBeLessThan(rowWidth / 2);
  }

  // E4: the pitch field, hint and counter live in the dock after the hand row; the Play-only bar holds Play and the slot
  // status. Scrolled so the row sits clear above the sticky region, the whole row is inside the viewport and above the bar,
  // the row is clear of the pitch dock, and the pitch, counter and Play are all in the viewport at once.
  await expect(p.locator(DOCK), "pitch dock present").toHaveCount(1);
  await scrollRowClearOfRegion(p);
  await expectAboveConfirmBar(p, row);
  expect(await p.locator(`${DOCK} input, ${DOCK} [data-pitch-count], ${DOCK} label`).count(), "pitch dock contents").toBe(3);
  expect(await p.locator(`${CONFIRM_BAR} input, ${CONFIRM_BAR} [data-pitch-count], ${CONFIRM_BAR} label`).count(), "Play bar is Play-only").toBe(0);
  const together = await p.evaluate(({ rowSel, dockSel, barSel }) => {
    const r = document.querySelector(rowSel)!.getBoundingClientRect();
    const dock = document.querySelector(dockSel)!.getBoundingClientRect();
    const pitch = document.querySelector(`${dockSel} input`)!.getBoundingClientRect();
    const counter = document.querySelector(`${dockSel} [data-pitch-count]`)!.getBoundingClientRect();
    const bar = document.querySelector(barSel)!.getBoundingClientRect();
    const play = Array.from(document.querySelectorAll(`${barSel} button`)).find((b) => b.textContent!.startsWith("Play"))!.getBoundingClientRect();
    return {
      rowTop: r.top, rowBottom: r.bottom, dockTop: dock.top, dockBottom: dock.bottom,
      pitchTop: pitch.top, pitchBottom: pitch.bottom, counterTop: counter.top, counterBottom: counter.bottom,
      barTop: bar.top, playTop: play.top, playBottom: play.bottom, h: window.innerHeight,
    };
  }, { rowSel: ROW, dockSel: DOCK, barSel: CONFIRM_BAR });
  const at = JSON.stringify(Object.fromEntries(Object.entries(together).map(([k, v]) => [k, Math.round(v)])));
  expect(together.rowTop, `row top in the viewport ${at}`).toBeGreaterThanOrEqual(0);
  expect(together.rowBottom, `row bottom above the bar ${at}`).toBeLessThanOrEqual(together.barTop + 0.5);
  expect(together.dockTop, `row clear of the pitch dock ${at}`).toBeGreaterThanOrEqual(together.rowBottom - 0.5);
  expect(together.dockBottom, `dock clear above the Play bar ${at}`).toBeLessThanOrEqual(together.barTop + 0.5);
  for (const [name, top, bottom] of [["pitch", together.pitchTop, together.pitchBottom], ["counter", together.counterTop, together.counterBottom], ["Play", together.playTop, together.playBottom]] as const) {
    expect(top, `${name} inside the viewport ${at}`).toBeGreaterThanOrEqual(-0.5);
    expect(bottom, `${name} inside the viewport ${at}`).toBeLessThanOrEqual(together.h + 0.5);
  }

  // E2: each card, brought into view inside the row, is fully above the bar and inside the row's client box.
  for (let i = 0; i < 7; i++) {
    await cards.nth(i).evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
    await expectAboveConfirmBar(p, cards.nth(i));
    const [card, client] = await Promise.all([boxOf(cards.nth(i)), clientBox(row)]);
    expect(card.left, `card ${i} left`).toBeGreaterThanOrEqual(client.left - 0.5);
    expect(card.right, `card ${i} right`).toBeLessThanOrEqual(client.right + 0.5);
    expect(card.top, `card ${i} top`).toBeGreaterThanOrEqual(client.top - 0.5);
    expect(card.bottom, `card ${i} bottom`).toBeLessThanOrEqual(client.bottom + 0.5);
  }

  // E3: a selected, focused card's raise and focus outline are not clipped by the row, top or bottom.
  const pick = cards.nth(3);
  await pick.click();
  await expect(pick).toHaveAttribute("aria-checked", "true");
  await pick.focus();
  await scrollRowToBar(p);
  await pick.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
  const [card, client] = await Promise.all([boxOf(pick), clientBox(row)]);
  expect(card.top - OUTLINE, "selected card's outline top").toBeGreaterThanOrEqual(client.top - 0.5);
  expect(card.bottom + OUTLINE, "selected card's outline bottom").toBeLessThanOrEqual(client.bottom + 0.5);
  await expect(p.getByRole("button", { name: /^Play "/ })).toBeInViewport({ ratio: 1 });

  // E3 at the row's ends: the first card's outline at scroll start and the last card's at scroll end are not clipped sideways.
  for (const [i, edge] of [[0, "start"], [6, "end"]] as const) {
    const end = cards.nth(i);
    await end.click();
    await expect(end).toHaveAttribute("aria-checked", "true");
    await end.focus();
    await row.evaluate((el, e) => { el.scrollLeft = e === "start" ? 0 : el.scrollWidth; }, edge);
    const [box, inner] = await Promise.all([boxOf(end), clientBox(row)]);
    if (edge === "start") expect(box.left - OUTLINE, "first card's outline left at scroll start").toBeGreaterThanOrEqual(inner.left - 0.5);
    else expect(box.right + OUTLINE, "last card's outline right at scroll end").toBeLessThanOrEqual(inner.right + 0.5);
  }

  await scan(p, "hand fold");
});

// E5, the strict fold: at scroll 0 the whole row sits above the Play-only bar, for every non-judge seat (so the host too,
// with its "Host console" row, whenever the host is not the judge; the first judge is random). The compact bar puts the
// pitch in the dock and Play alone in the sticky bar.
test("E5 at 390x844 with Pitch on, every non-judge seat's whole hand row sits above the Play-only bar at scroll 0", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  expect(players).toHaveLength(3);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    await expect(p.locator(CARDS)).toHaveCount(7);
    await expectAboveConfirmBar(p, p.locator(ROW));
    // #237: the whole confirm region (dock plus Play) is the sticky bar and the hand row's bottom reaches under its top at
    // scroll 0 (the 360 px table above it is fixed): the row's top stays above the region, and one short scroll (at most
    // the dock's height) brings the whole row clear of it, then back.
    const region = await p.evaluate((rowSel) => {
      const row = document.querySelector(rowSel)!.getBoundingClientRect();
      const top = document.querySelector("[data-confirm-region]")!.getBoundingClientRect().top;
      return { rowTop: row.top, rowBottom: row.bottom, regionTop: top, overlap: Math.max(0, row.bottom - top) };
    }, ROW);
    expect(region.rowTop, `row top above the confirm region top ${JSON.stringify(region)}`).toBeLessThan(region.regionTop);
    expect(region.overlap, `row under the region at scroll 0 ${JSON.stringify(region)}`).toBeLessThanOrEqual(64);
    await scrollRowClearOfRegion(p);
    const cleared = await p.evaluate((rowSel) => ({ bottom: document.querySelector(rowSel)!.getBoundingClientRect().bottom, top: document.querySelector("[data-confirm-region]")!.getBoundingClientRect().top }), ROW);
    expect(cleared.bottom, `row clear of the region after scrolling ${JSON.stringify(cleared)}`).toBeLessThanOrEqual(cleared.top + 0.5);
    await p.evaluate(() => window.scrollTo(0, 0));
    const boxes = await p.evaluate((rowSel) => {
      const r = document.querySelector(rowSel)!.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, h: window.innerHeight };
    }, ROW);
    expect(boxes.top, "row top in the viewport").toBeGreaterThanOrEqual(0);
    expect(boxes.bottom, "row bottom inside the viewport").toBeLessThanOrEqual(boxes.h + 0.5);
  }
});

// #206 L1 (LLD 7 section 7.1a): at 844x390 with Pitch on, every non-judge seat (the host too when not the judge) has its
// own seat box fully inside the viewport and at least one hand card fully inside the viewport and above the Play-only bar
// at scroll 0, the page has no sideways scroll, the table holds no focusable element, and axe is green.
test("L1 at 844x390 with Pitch on, every non-judge seat's own seat and a hand card fit above the Play-only bar, with axe green", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4, { width: 844, height: 390 });
  expect(players).toHaveLength(3);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    await expect(p.locator(CARDS)).toHaveCount(7);
    const read = await p.evaluate(({ rowSel, barSel }) => {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const viewer = document.querySelector("ol[aria-label='Seats at the table'] [data-viewer]")!;
      const cards = [...document.querySelectorAll(`${rowSel} [role="radio"]`)].map(rect);
      const bar = document.querySelector(barSel)!;
      const table = document.querySelector("ol[aria-label='Seats at the table']")!;
      const felt = document.querySelector("[data-felt]")!;
      const focusableSel = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
      return {
        w: window.innerWidth,
        h: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        viewer: rect(viewer),
        cards,
        bar: rect(bar),
        focusable: [...table.querySelectorAll(focusableSel), ...felt.querySelectorAll(focusableSel)].length,
      };
    }, { rowSel: ROW, barSel: CONFIRM_BAR });
    const at = JSON.stringify(Object.fromEntries(Object.entries(read).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v])));
    expect(read.viewer.top, `viewer seat top ${at}`).toBeGreaterThanOrEqual(0);
    expect(read.viewer.left, `viewer seat left ${at}`).toBeGreaterThanOrEqual(0);
    expect(read.viewer.right, `viewer seat right ${at}`).toBeLessThanOrEqual(read.w + 0.5);
    expect(read.viewer.bottom, `viewer seat bottom ${at}`).toBeLessThanOrEqual(read.h + 0.5);
    expect(read.cards.some((c) => c.top >= 0 && c.left >= 0 && c.right <= read.w + 0.5 && c.bottom <= read.h + 0.5 && c.bottom <= read.bar.top + 0.5), `a hand card fully inside the viewport above the Play bar ${at}`).toBe(true);
    expect(read.scrollWidth, "no sideways scroll").toBeLessThanOrEqual(read.w);
    expect(read.focusable, "no focusable element in the table").toBe(0);
    await scan(p, "short landscape hand");
  }
});

// #206 E4 short-landscape pitch line (LLD 7 section 7.1a): at 844x390 with Pitch on, the dock's label, input and counter
// sit on one line, the input is still described by the hint and the counter, and Play is the only button in the sticky bar.
test("E4 short landscape 844x390: the pitch label, input and counter sit on one line, hint and counter stay described, and Play is alone in the bar", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4, { width: 844, height: 390 });
  expect(players).toHaveLength(3);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    await expect(p.locator(CARDS)).toHaveCount(7);
    await expect(p.locator(DOCK), "pitch dock present").toHaveCount(1);
    const read = await p.evaluate(({ dockSel, barSel }) => {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const bar = document.querySelector(barSel)!;
      const dock = document.querySelector(dockSel)!;
      const label = dock.querySelector("label")!;
      const input = dock.querySelector("input")!;
      const counter = dock.querySelector("[data-pitch-count]")!;
      const described = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id));
      const text = (el: Element | null) => el?.textContent ?? "";
      return {
        label: rect(label),
        input: rect(input),
        counter: rect(counter),
        describedIds: described.map((el) => el?.id ?? null),
        describedText: described.map(text),
        barButtons: [...bar.querySelectorAll("button")].map((b) => b.textContent ?? ""),
        barInputs: bar.querySelectorAll("input").length,
      };
    }, { dockSel: DOCK, barSel: CONFIRM_BAR });
    const at = JSON.stringify(read);
    const cy = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2;
    expect(Math.abs(cy(read.label) - cy(read.input)), `label centred on the input line ${at}`).toBeLessThanOrEqual(1);
    expect(Math.abs(cy(read.counter) - cy(read.input)), `counter centred on the input line ${at}`).toBeLessThanOrEqual(1);
    expect(read.label.right, `label before input ${at}`).toBeLessThanOrEqual(read.input.left + 0.5);
    expect(read.input.right, `input before counter ${at}`).toBeLessThanOrEqual(read.counter.left + 0.5);
    expect(read.describedIds, `described elements ${at}`).toHaveLength(2);
    expect(read.describedText.some((t) => t.includes("Don't say whose card it is")), `described by the hint ${at}`).toBe(true);
    expect(read.describedText.some((t) => /\d+ of \d+ characters/.test(t)), `described by the counter ${at}`).toBe(true);
    expect(read.barButtons.length, `one button in the play bar ${at}`).toBe(1);
    expect(read.barButtons[0], `Play alone in the play bar ${at}`).toMatch(/^Play/);
    expect(read.barInputs, "no pitch input in the play bar").toBe(0);
  }
});

// #237 H1/H2 (LLD 7 section 7.3): the whole confirm region is the one sticky bottom bar, so at scroll 0 the dock's label,
// input, counter and (when visible) hint are inside the viewport, none overlaps Play, and each is what the browser paints at
// its own centre (not covered by the bar). Before the fix only the inner Play bar stuck, and it covered the dock.
async function dockVisibleClearOfPlay(page: Page, label: string): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator(CARDS)).toHaveCount(7);
  const read = await page.evaluate(({ dockSel, barSel }) => {
    const dock = document.querySelector(dockSel)!;
    const bar = document.querySelector(barSel)!.getBoundingClientRect();
    const parts = {
      label: dock.querySelector("label")!,
      input: dock.querySelector("input")!,
      counter: dock.querySelector("[data-pitch-count]")!,
      hint: dock.querySelector("[data-pitch-hint]")!,
    };
    const out = Object.entries(parts).map(([name, el]) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { name, top: r.top, bottom: r.bottom, w: r.width, h: r.height, painted: !!hit && (el === hit || el.contains(hit)) };
    });
    const input = dock.querySelector("input")!;
    const hint = dock.querySelector("[data-pitch-hint]")!;
    const region = document.querySelector("[data-confirm-region]")!.getBoundingClientRect();
    // The hint stays a real element the input is described by, and is also the placeholder where the line is hidden.
    const hintWired = !!hint.id && (input.getAttribute("aria-describedby") ?? "").split(/\s+/).includes(hint.id) && input.placeholder === hint.textContent;
    return { h: window.innerHeight, barTop: bar.top, parts: out, regionH: region.height, hintWired };
  }, { dockSel: DOCK, barSel: CONFIRM_BAR });
  const at = `${label} ${JSON.stringify({ h: read.h, regionH: Math.round(read.regionH), barTop: Math.round(read.barTop), parts: read.parts.map((p) => `${p.name} ${Math.round(p.top)}..${Math.round(p.bottom)} painted=${p.painted}`) })}`;
  expect(read.hintWired, `the hint element is described and is the placeholder ${at}`).toBe(true);
  for (const p of read.parts) {
    if (p.w <= 1 || p.h <= 1) continue; // the hint is visually hidden in short landscape (still described)
    expect(p.top, `${p.name} top in the viewport ${at}`).toBeGreaterThanOrEqual(0);
    expect(p.bottom, `${p.name} above the Play bar ${at}`).toBeLessThanOrEqual(read.barTop + 0.5);
    expect(p.painted, `${p.name} painted, not behind the bar ${at}`).toBe(true);
  }
}

test("H1 at 390x844 with Pitch on, the pitch label, input and counter (the hint is described, visually hidden) sit above the Play bar at scroll 0", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  for (const p of players) await dockVisibleClearOfPlay(p, "390x844");
});

test("H2 at 844x390 with Pitch on, the pitch label, input and counter sit above the Play bar at scroll 0", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4, { width: 844, height: 390 });
  for (const p of players) await dockVisibleClearOfPlay(p, "844x390");
});

// #237 F1: keyboard focus on the last hand card never leaves it under the sticky confirm region: `scroll-padding-bottom`
// follows the measured region, so the browser scrolls the page just far enough, and the card's centre is what is painted there.
test("F1 at 390x844 focusing the last hand card leaves it painted above the confirm region", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    const cards = p.locator(CARDS);
    await expect(cards).toHaveCount(7);
    await cards.nth(6).focus();
    await expect.poll(() => p.evaluate(({ cardSel, regionSel }) => {
      const cards = document.querySelectorAll(cardSel);
      const last = cards[cards.length - 1]!;
      const r = last.getBoundingClientRect();
      const region = document.querySelector(regionSel)!.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const padding = parseFloat(document.documentElement.style.scrollPaddingBottom || "0");
      // The padding is the measured region height (the inset from the viewport's bottom edge to the region's top, within a pixel).
      return { ok: !!hit && last.contains(hit) && r.bottom <= region.top + 0.5 && Math.abs(padding - (window.innerHeight - region.top)) <= 1, bottom: Math.round(r.bottom), regionTop: Math.round(region.top), padding: document.documentElement.style.scrollPaddingBottom };
    }, { cardSel: CARDS, regionSel: "[data-confirm-region]" }), { message: "last card clear of the confirm region after focus" }).toMatchObject({ ok: true });
  }
});

// #225 (hand): no hand card text breaks inside a word at 390x844. The live cards are read as rendered; the first card then takes
// each sample (the longest-word red card of each pack and the owner's "A suspiciously friendly goose"), sized by the same helper.
const longestRed = (pack: readonly string[]): string => [...pack].sort((a, b) => Math.max(...b.split(/[ -]/).map((w) => w.length)) - Math.max(...a.split(/[ -]/).map((w) => w.length)))[0]!;
const HAND_SAMPLES = ["A suspiciously friendly goose", longestRed(FAMILY_RED), longestRed(ADULT_RED), "Extraordinarily-unreasonable behaviour"];

test("W6 at 390x844 no hand card text breaks inside a word, live or for the longest-word red cards of both packs (#225)", async ({ page, device }) => {
  const { players } = await reachHand(page, device, 4);
  const p = players[0]!;
  await expect(p.locator(CARDS)).toHaveCount(7);
  const rows = await p.evaluate(({ sel, samples, sizes }) => {
    const cards = [...document.querySelectorAll<HTMLElement>(sel)];
    const walk = (card: HTMLElement) => {
      const node = card.querySelector<HTMLElement>("[data-card-text]")!.firstChild as Text;
      const range = document.createRange();
      const lines: string[] = [];
      let line = "";
      let top: number | null = null;
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        if (rect === undefined) { line += node.data[i]; continue; }
        if (top !== null && Math.abs(rect.top - top) > 2) { lines.push(line); line = ""; }
        top = rect.top;
        line += node.data[i];
      }
      lines.push(line);
      const text = card.querySelector<HTMLElement>("[data-card-text]")!;
      return { phrase: node.data, lines, fits: text.scrollWidth <= text.clientWidth && card.scrollWidth <= card.clientWidth, hyphens: getComputedStyle(card).hyphens };
    };
    const out = cards.map(walk);
    const first = cards[0]!;
    const span = first.querySelector<HTMLElement>("[data-card-text]")!;
    const original = span.textContent ?? "";
    const originalSize = first.style.fontSize;
    samples.forEach((phrase, i) => {
      span.textContent = phrase;
      first.style.fontSize = `${sizes[i]}px`;
      out.push(walk(first));
    });
    span.textContent = original;
    first.style.fontSize = originalSize;
    return out;
  }, { sel: CARDS, samples: HAND_SAMPLES, sizes: HAND_SAMPLES.map((t) => fitFontPx(t, 200, 18)) });
  for (const row of rows) {
    const whole = row.lines.every((line, i) => i === row.lines.length - 1 || /[\s-]$/.test(line) || row.phrase[row.lines.slice(0, i + 1).join("").length] === " ");
    expect(whole, `"${row.phrase}" breaks only at whitespace or a hyphen: ${JSON.stringify(row.lines)}`).toBe(true);
    expect(row.fits, `"${row.phrase}" unclipped`).toBe(true);
    expect(row.hyphens).toBe("auto");
  }
});
