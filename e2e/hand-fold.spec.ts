import type { Locator, Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { scan } from "./support/a11y";
import { ADULT_RED } from "../packages/engine/src/content/adult";
import { FAMILY_RED } from "../packages/engine/src/content/family";
import { fitFontPx } from "../apps/web/src/table/slots";
import { CONFIRM_BAR, PHONE, reachHand } from "./support/fold";

// #221 (LLD 7 sections 7.1a, 7.3 and 11.2): the hand is 144 px compact cards in wrapping rows, under the table and above
// the sticky confirm bar, with no sideways scroll inside the hand or on the page. The phone measure is the Pixel project at
// 390x844; the 1280x720 desktop case runs on the desktop project, and each test gates its own project explicitly.
test.slow();

const ROW = '[data-screen="hand"] [role="radiogroup"]';
const DOCK = "[data-pitch-dock]";
const CARDS = `${ROW} [role="radio"]`;
/** The selected card's raise (`-translate-y-1`, already in its box) leaves this much outline outside the box: 3 px plus a 2 px offset. */
const OUTLINE = 5;
/** A compact hand card's width (`w-36`). */
const CARD_WIDTH = 144;

type Box = { top: number; bottom: number; left: number; right: number };
const boxOf = (el: Locator): Promise<Box> => el.evaluate((e) => {
  const box = e.getBoundingClientRect();
  return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
});

/** Scroll the page so the hand's bottom sits clear above the sticky confirm region (dock plus Play), #237. */
async function scrollRowClearOfRegion(page: Page): Promise<void> {
  await page.evaluate(({ row, region }) => {
    window.scrollTo(0, 0);
    const delta = document.querySelector(row)!.getBoundingClientRect().bottom - document.querySelector(region)!.getBoundingClientRect().top;
    if (delta > 0) window.scrollBy(0, delta);
  }, { row: ROW, region: "[data-confirm-region]" });
}

/**
 * #221 E1-E4: the seven-card wrapped hand has no sideways scroll (inside or on the page), every card is horizontal inside
 * the hand and viewport and in multiple wrapped rows, the dock and Play follow the hand, and every card is reachable by
 * vertical page scroll and selectable with its 4 px raise and 5 px outline (3 px outline at 2 px offset) unclipped and
 * clear of every other card at every column and row. Axe runs in light and dark at the page's viewport.
 */
async function expectWrappedHand(p: Page, width: number, label: string): Promise<void> {
  await p.evaluate(() => window.scrollTo(0, 0));
  const row = p.locator(ROW);
  const cards = p.locator(CARDS);
  await expect(cards).toHaveCount(7);
  await expect(p.getByLabel(/^pitch/i)).toBeVisible();
  const initial = await cards.evaluateAll((els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    return { docTop: b.top + window.scrollY, left: b.left, right: b.right, width: b.width, height: b.height };
  }));
  const rowStart = await row.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, left: b.left, right: b.right };
  });
  const pageSW = await p.evaluate(() => document.scrollingElement!.scrollWidth);
  expect(pageSW, `page scroll width (${label})`).toBeLessThanOrEqual(width);
  expect(rowStart.scrollWidth, `hand scroll width against its client width (${label})`).toBeLessThanOrEqual(rowStart.clientWidth);
  const tops = initial.map((b) => b.docTop);
  const rows = tops.filter((t, i) => tops.findIndex((u) => Math.abs(u - t) <= 1) === i);
  expect(rows.length, `wrapped rows (${label})`).toBeGreaterThanOrEqual(2);
  for (const [i, b] of initial.entries()) {
    expect(b.height, `card ${i} height (${label})`).toBeGreaterThanOrEqual(44);
    expect(b.width, `card ${i} width (${label})`).toBeLessThanOrEqual(CARD_WIDTH + 0.5);
    expect(b.left, `card ${i} left inside the hand (${label})`).toBeGreaterThanOrEqual(rowStart.left - 0.5);
    expect(b.right, `card ${i} right inside the hand (${label})`).toBeLessThanOrEqual(rowStart.right + 0.5);
    expect(b.left, `card ${i} left inside the viewport (${label})`).toBeGreaterThanOrEqual(-0.5);
    expect(b.right, `card ${i} right inside the viewport (${label})`).toBeLessThanOrEqual(width + 0.5);
  }

  // E4: the pitch field and counter live in the dock after the hand; Play-only bar holds Play and slot status. Scrolled clear
  // of the sticky confirm region, the whole wrapped hand, the dock's input/counter and Play are inside the viewport.
  await expect(p.locator(DOCK), "pitch dock present").toHaveCount(1);
  await scrollRowClearOfRegion(p);
  const cleared = await p.evaluate(({ rowSel, regionSel }) => {
    const r = document.querySelector(rowSel)!.getBoundingClientRect();
    const reg = document.querySelector(regionSel)!.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, regionTop: reg.top, h: window.innerHeight };
  }, { rowSel: ROW, regionSel: "[data-confirm-region]" });
  const clearedAt = JSON.stringify(Object.fromEntries(Object.entries(cleared).map(([k, v]) => [k, Math.round(v)])));
  expect(cleared.top, `hand top in the viewport after scrolling clear (${label}) ${clearedAt}`).toBeGreaterThanOrEqual(-0.5);
  expect(cleared.bottom, `hand bottom clear above the confirm region (${label}) ${clearedAt}`).toBeLessThanOrEqual(cleared.regionTop + 0.5);
  expect(await p.locator(`${DOCK} input, ${DOCK} [data-pitch-count], ${DOCK} label`).count(), "pitch dock contents").toBe(3);
  expect(await p.locator(`${CONFIRM_BAR} input, ${CONFIRM_BAR} [data-pitch-count], ${CONFIRM_BAR} label`).count(), "Play bar is Play-only").toBe(0);
  const together = await p.evaluate(({ dockSel, barSel, regionSel }) => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const dock = rect(document.querySelector(dockSel)!);
    const pitch = rect(document.querySelector(`${dockSel} input`)!);
    const counter = rect(document.querySelector(`${dockSel} [data-pitch-count]`)!);
    const bar = rect(document.querySelector(barSel)!);
    const play = rect(Array.from(document.querySelectorAll(`${barSel} button`)).find((b) => b.textContent!.startsWith("Play"))!);
    const region = rect(document.querySelector(regionSel)!);
    return {
      dockTop: dock.top, dockBottom: dock.bottom, regionTop: region.top,
      pitchTop: pitch.top, pitchBottom: pitch.bottom, counterTop: counter.top, counterBottom: counter.bottom,
      barTop: bar.top, playTop: play.top, playBottom: play.bottom, h: window.innerHeight,
    };
  }, { dockSel: DOCK, barSel: CONFIRM_BAR, regionSel: "[data-confirm-region]" });
  const at = JSON.stringify(Object.fromEntries(Object.entries(together).map(([k, v]) => [k, Math.round(v)])));
  expect(together.dockTop, `dock clear of the hand above it (${label}) ${at}`).toBeGreaterThanOrEqual(cleared.bottom - 0.5);
  expect(together.dockBottom, `dock clear above the Play bar (${label}) ${at}`).toBeLessThanOrEqual(together.barTop + 0.5);
  for (const [name, top, bottom] of [["pitch", together.pitchTop, together.pitchBottom], ["counter", together.counterTop, together.counterBottom], ["Play", together.playTop, together.playBottom]] as const) {
    expect(top, `${name} inside the viewport (${label}) ${at}`).toBeGreaterThanOrEqual(-0.5);
    expect(bottom, `${name} inside the viewport (${label}) ${at}`).toBeLessThanOrEqual(together.h + 0.5);
  }

  // E2/E3: every card is reachable by vertical page scroll, selectable, raised 4 px with its 3 px outline at a 2 px offset
  // (5 px outside the card) unclipped by the hand or viewport, and the outline never overlaps another card in any row/column.
  for (let i = 0; i < 7; i++) {
    const card = cards.nth(i);
    await card.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
    const reach = await card.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const reg = document.querySelector("[data-confirm-region]")!.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, regTop: reg.top };
    });
    expect(reach.top, `card ${i} reachable inside the viewport (${label})`).toBeGreaterThanOrEqual(-0.5);
    expect(reach.bottom, `card ${i} reachable above the confirm region (${label})`).toBeLessThanOrEqual(reach.regTop + 0.5);
    await card.click();
    await expect(card).toHaveAttribute("aria-checked", "true");
    await card.focus();
    await card.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
    const [box, rowBox, others, style, region, docTop] = await Promise.all([
      boxOf(card),
      boxOf(row),
      cards.evaluateAll((els, idx) => els.filter((_, j) => j !== idx).map((el) => {
        const b = el.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
      }), i),
      card.evaluate((el) => {
        const s = getComputedStyle(el);
        return { style: s.outlineStyle, width: s.outlineWidth, offset: s.outlineOffset };
      }),
      p.evaluate(() => {
        const r = document.querySelector("[data-confirm-region]")!.getBoundingClientRect();
        return { top: r.top, h: window.innerHeight };
      }),
      card.evaluate((el) => el.getBoundingClientRect().top + window.scrollY),
    ]);
    expect(box.top, `card ${i} visible top (${label})`).toBeGreaterThanOrEqual(-0.5);
    expect(box.bottom, `card ${i} visible above the confirm region (${label})`).toBeLessThanOrEqual(region.top + 0.5);
    expect(style.style, `card ${i} focus outline style (${label})`).not.toBe("none");
    expect(style.width, `card ${i} focus outline width (${label})`).toBe("3px");
    expect(style.offset, `card ${i} focus outline offset (${label})`).toBe("2px");
    expect(Math.abs(docTop - (initial[i]!.docTop - 4)), `card ${i} raise (${label})`).toBeLessThanOrEqual(0.6);
    const outline = { top: box.top - OUTLINE, bottom: box.bottom + OUTLINE, left: box.left - OUTLINE, right: box.right + OUTLINE };
    expect(outline.left, `card ${i} outline left inside the hand (${label})`).toBeGreaterThanOrEqual(rowBox.left - 0.5);
    expect(outline.right, `card ${i} outline right inside the hand (${label})`).toBeLessThanOrEqual(rowBox.right + 0.5);
    expect(outline.top, `card ${i} outline top inside the hand (${label})`).toBeGreaterThanOrEqual(rowBox.top - 0.5);
    expect(outline.bottom, `card ${i} outline bottom inside the hand (${label})`).toBeLessThanOrEqual(rowBox.bottom + 0.5);
    expect(outline.left, `card ${i} outline left inside the viewport (${label})`).toBeGreaterThanOrEqual(-0.5);
    expect(outline.right, `card ${i} outline right inside the viewport (${label})`).toBeLessThanOrEqual(width + 0.5);
    for (const [j, o] of others.entries()) {
      const overlaps = outline.left < o.right - 0.5 && outline.right > o.left + 0.5 && outline.top < o.bottom - 0.5 && outline.bottom > o.top + 0.5;
      expect(overlaps, `card ${i} outline overlaps card ${j === i ? -1 : j} (${label})`).toBe(false);
    }
  }
  await scan(p, label);
}

test("E1-E4 at 390x844 with Pitch on, the seven cards wrap without sideways scroll, each reachable and selectable with its raise and outline unclipped", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
  const { players } = await reachHand(page, device, 4);
  await expectWrappedHand(players[0]!, PHONE.width, "hand fold 390x844");
});

// #221 E5: at 390x844 with Pitch on, every non-judge seat's wrapped hand has no sideways scroll (inside or on the page),
// sits in multiple rows with every card horizontal inside the hand and viewport, and every card is reachable by vertical
// page scroll and clear of the sticky confirm region — the old strict scroll-0 whole-hand fold traded for vertical reach.
test("E5 at 390x844 with Pitch on, every non-judge seat's wrapped hand has no sideways scroll and every card is reachable by vertical page scroll", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
  const { players } = await reachHand(page, device, 4);
  expect(players).toHaveLength(3);
  for (const p of players) {
    await p.evaluate(() => window.scrollTo(0, 0));
    const row = p.locator(ROW);
    const cards = p.locator(CARDS);
    await expect(cards).toHaveCount(7);
    const read = await row.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const boxes = [...el.querySelectorAll<HTMLElement>("[role='radio']")].map((c) => {
        const b = c.getBoundingClientRect();
        return { top: b.top, left: b.left, right: b.right };
      });
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        left: r.left,
        right: r.right,
        docWidth: document.documentElement.scrollWidth,
        w: window.innerWidth,
        boxes,
      };
    });
    expect(read.scrollWidth, "hand has no sideways scroll").toBeLessThanOrEqual(read.clientWidth);
    expect(read.docWidth, "page has no sideways scroll").toBeLessThanOrEqual(PHONE.width);
    const tops = read.boxes.map((b) => Math.round(b.top));
    expect(new Set(tops).size, `wrapped rows ${tops.join(", ")}`).toBeGreaterThanOrEqual(2);
    for (const [i, b] of read.boxes.entries()) {
      expect(b.left, `card ${i} left inside the hand`).toBeGreaterThanOrEqual(read.left - 0.5);
      expect(b.right, `card ${i} right inside the hand`).toBeLessThanOrEqual(read.right + 0.5);
      expect(b.left, `card ${i} left inside the viewport`).toBeGreaterThanOrEqual(-0.5);
      expect(b.right, `card ${i} right inside the viewport`).toBeLessThanOrEqual(PHONE.width + 0.5);
    }
    for (let i = 0; i < 7; i++) {
      const card = cards.nth(i);
      await card.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      const reach = await card.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const reg = document.querySelector("[data-confirm-region]")!.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, regTop: reg.top, left: b.left, right: b.right, h: window.innerHeight };
      });
      const at = JSON.stringify(Object.fromEntries(Object.entries(reach).map(([k, v]) => [k, Math.round(v)])));
      expect(reach.top, `card ${i} top inside the viewport ${at}`).toBeGreaterThanOrEqual(-0.5);
      expect(reach.bottom, `card ${i} reachable above the confirm region ${at}`).toBeLessThanOrEqual(reach.regTop + 0.5);
      expect(reach.left, `card ${i} left inside the viewport ${at}`).toBeGreaterThanOrEqual(-0.5);
      expect(reach.right, `card ${i} right inside the viewport ${at}`).toBeLessThanOrEqual(PHONE.width + 0.5);
    }
  }
});

// #221 W1 desktop (LLD 7 section 7.1a): at 1280x720 with Pitch on, the seven cards wrap in multiple rows with no sideways
// scroll inside the hand or on the page, every card is horizontal inside the hand and viewport, and every card is reachable
// by vertical page scroll and selectable with its raise and outline unclipped at every column and row; axe light and dark.
test("W1 at 1280x720 (desktop) with Pitch on, the wrapped hand has no sideways scroll, every card is reachable and selectable with its raise and outline unclipped", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the desktop hand layout is measured on the desktop project at 1280x720");
  const { players } = await reachHand(page, device, 4, { width: 1280, height: 720 });
  await expectWrappedHand(players[0]!, 1280, "hand desktop 1280x720");
});

// #206 L1 (LLD 7 section 7.1a): at 844x390 with Pitch on, every non-judge seat (the host too when not the judge) has its
// own seat box fully inside the viewport and at least one hand card fully inside the viewport and above the Play-only bar
// at scroll 0, the page has no sideways scroll, the table holds no focusable element, and axe is green.
test("L1 at 844x390 with Pitch on, every non-judge seat's own seat and a hand card fit above the Play-only bar, with axe green", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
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
test("E4 short landscape 844x390: the pitch label, input and counter sit on one line, hint and counter stay described, and Play is alone in the bar", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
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

test("H1 at 390x844 with Pitch on, the pitch label, input and counter (the hint is described, visually hidden) sit above the Play bar at scroll 0", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
  const { players } = await reachHand(page, device, 4);
  for (const p of players) await dockVisibleClearOfPlay(p, "390x844");
});

test("H2 at 844x390 with Pitch on, the pitch label, input and counter sit above the Play bar at scroll 0", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
  const { players } = await reachHand(page, device, 4, { width: 844, height: 390 });
  for (const p of players) await dockVisibleClearOfPlay(p, "844x390");
});

// #237 F1: keyboard focus on the last hand card never leaves it under the sticky confirm region: `scroll-padding-bottom`
// follows the measured region, so the browser scrolls the page just far enough, and the card's centre is what is painted there.
test("F1 at 390x844 focusing the last hand card leaves it painted above the confirm region", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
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
const HAND_SAMPLES = ["A suspiciously friendly goose", longestRed(FAMILY_RED), longestRed(ADULT_RED)];

test("W6 at 390x844 no hand card text breaks inside a word, live or for the longest-word red cards of both packs (#225)", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the fold is measured on the phone project");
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
  }, { sel: CARDS, samples: HAND_SAMPLES, sizes: HAND_SAMPLES.map((t) => fitFontPx(t, 200, 18, 11)) });
  for (const row of rows) {
    const whole = row.lines.every((line, i) => i === row.lines.length - 1 || /[\s-]$/.test(line) || row.phrase[row.lines.slice(0, i + 1).join("").length] === " ");
    expect(whole, `"${row.phrase}" breaks only at whitespace or a hyphen: ${JSON.stringify(row.lines)}`).toBe(true);
    expect(row.fits, `"${row.phrase}" unclipped`).toBe(true);
    expect(row.hyphens).toBe("auto");
  }
});
