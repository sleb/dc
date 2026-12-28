import type { Page } from "@playwright/test";
import { expect, onlyInProject, test } from "./support/fixtures";
import { PHONE, reachHand } from "./support/fold";
import { seedTable } from "./support/seed";

// #224 (LLD 7 section 7.1a Layout and header cell): the table box clears the header cell (chrome, bar, standings band, talk
// trigger and the Spectating banner) by the `.tbl` top margin, 12 px = the felt's 6 px outward rim plus a 6 px visible gap. The
// check is a 2D rect separation (the larger of the four edge gaps between two rects), so it holds whatever layout the header
// takes: portrait, the 1280x720 two-column desktop and the 844x390 short landscape. They need the emulator harness, so they
// run at the slice gate.
test.slow();

const LANDSCAPE = { width: 844, height: 390 } as const;
const DESKTOP = { width: 1280, height: 720 } as const;
/** The felt's outward rim and outline (`[data-felt-surface]` box-shadow spreads 5 px and 6 px) and the reserved visible gap. */
const RIM = 6;
const VISIBLE_GAP = 6;

type Rect = { left: number; top: number; right: number; bottom: number };
type Named = { name: string; rect: Rect };

/** Edge gap between two rects: positive when separated along some axis, negative (the overlap depth) when they intersect. */
const gap = (a: Rect, b: Rect): number => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
const inflate = (r: Rect, by: number): Rect => ({ left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by });

/** The header's rects (bar, its icon links, band, talk trigger, banner when present) and the table's painted rects. */
async function read(page: Page): Promise<{ header: Named[]; table: Named[]; barHeight: number; sideways: number }> {
  return page.evaluate(() => {
    const box = (el: Element): { left: number; top: number; right: number; bottom: number } => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const all = (name: string, sel: string, root: ParentNode = document) => [...root.querySelectorAll(sel)].map((el, i) => ({ name: `${name}${i}`, rect: box(el) }));
    const bar = document.querySelector("[data-scene-bar]")!;
    const seats = [...document.querySelectorAll("[data-seat-tile]")];
    const topTile = seats.reduce((best, el) => (el.getBoundingClientRect().top < best.getBoundingClientRect().top ? el : best));
    const plate = topTile.parentElement!.children[1]!;
    return {
      header: [
        // The bar row is a transparent flex row (`px-4`, no fill): what paints is its title, subtitle, save chip and icon links.
        ...all("barTitle", "[data-scene-bar] h1"),
        ...all("barSubtitle", "[data-scene-subtitle]"),
        ...all("barSave", "[data-save]"),
        ...all("barLink", "[data-scene-bar] a"),
        ...all("band", "[data-standings]"),
        ...all("talk", "[data-talk-trigger]"),
        ...all("banner", '[data-banner="spectating"]'),
      ],
      table: [
        { name: "felt", rect: box(document.querySelector("[data-felt]")!) },
        { name: "topSeatTile", rect: box(topTile) },
        { name: "topSeatPlate", rect: box(plate) },
      ],
      barHeight: bar.getBoundingClientRect().height,
      sideways: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

/** Every painted table rect (the felt inflated by the rim, the top seat's tile and plate) is at least the visible gap from every header rect. */
async function expectClear(page: Page, at: string, want: { talk: boolean; banner?: boolean }): Promise<void> {
  const { header, table, barHeight, sideways } = await read(page);
  const names = header.map((h) => h.name.replace(/\d+$/, ""));
  expect(names, `${at}: the bar title and the band are measured`).toEqual(expect.arrayContaining(["barTitle", "band"]));
  expect(names.includes("talk"), `${at}: talk trigger measured`).toBe(want.talk);
  expect(names.includes("banner"), `${at}: spectating banner measured`).toBe(want.banner === true);
  const short: string[] = [];
  for (const t of table) {
    const painted = t.name === "felt" ? inflate(t.rect, RIM) : t.rect;
    for (const h of header) {
      const g = gap(painted, h.rect);
      if (g < VISIBLE_GAP) short.push(`${t.name}${t.name === "felt" ? " (+rim)" : ""} vs ${h.name}: ${Math.round(g * 10) / 10} px`);
    }
  }
  expect(short, `${at}: table rects at least ${VISIBLE_GAP} px from every header rect`).toEqual([]);
  expect(Math.abs(barHeight - 44), `${at}: the bar stays 44 px (${barHeight})`).toBeLessThanOrEqual(1);
  expect(sideways, `${at}: no sideways scroll`).toBeLessThanOrEqual(0);
}


type Fit = {
  felt: Rect;
  seats: Rect[];
  band: Rect | null;
  bars: Rect[];
  slot: Rect;
  scene: Rect;
  scenePadRight: number;
  talk: Rect | null;
  viewport: { w: number; h: number };
  scrollY: number;
  sideways: number;
};

/** The geometry the short-landscape column (#242) contracts: the felt, every seat stack, the band, the bar's painted children, the header slot and the scene. */
async function readFit(page: Page): Promise<Fit> {
  return page.evaluate(() => {
    const box = (el: Element): { left: number; top: number; right: number; bottom: number } => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const one = (sel: string) => document.querySelector(sel);
    const scene = one("[data-table-scene]")!;
    const talk = one("[data-talk-trigger]");
    const band = one("[data-standings]");
    return {
      felt: box(one("[data-felt]")!),
      seats: [...document.querySelectorAll("ol[aria-label] > li")].map(box),
      band: band === null ? null : box(band),
      bars: [...document.querySelectorAll("[data-scene-bar] h1, [data-scene-bar] a, [data-save]")].map(box),
      slot: box(one("[data-scene-header-slot]")!),
      scene: box(scene),
      scenePadRight: Number.parseFloat(getComputedStyle(scene).paddingRight),
      talk: talk === null ? null : box(talk),
      viewport: { w: window.innerWidth, h: window.innerHeight },
      scrollY: window.scrollY,
      sideways: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

const inside = (r: Rect, w: number, h: number): boolean => r.left >= -0.5 && r.top >= -0.5 && r.right <= w + 0.5 && r.bottom <= h + 0.5;

/** SL1: at scroll 0 the rim-inflated felt and every seat stack are inside the viewport, and nothing scrolls sideways. */
async function expectInsideViewport(page: Page, at: string): Promise<void> {
  const f = await readFit(page);
  expect(f.scrollY, `${at}: measured at scroll 0`).toBe(0);
  const out: string[] = [];
  if (!inside(inflate(f.felt, RIM), f.viewport.w, f.viewport.h)) out.push(`felt+rim ${JSON.stringify(inflate(f.felt, RIM))}`);
  f.seats.forEach((s, i) => !inside(s, f.viewport.w, f.viewport.h) && out.push(`seat ${i} ${JSON.stringify(s)}`));
  expect(f.seats.length, `${at}: seat stacks measured`).toBeGreaterThan(0);
  expect(out, `${at}: inside ${f.viewport.w}x${f.viewport.h}`).toEqual([]);
  expect(f.sideways, `${at}: no sideways scroll`).toBeLessThanOrEqual(0);
}

/**
 * SL2: the header slot (so the band) spans the whole scene: the scene's padding box at 844x390, where the slot reaches over
 * the table column and the root's `pr-4`, and its content box elsewhere. SL3 (844x390 only): the bar sits in column 1 under
 * the band, clear of the felt's rim by the visible gap.
 */
async function expectBandSpans(page: Page, at: string, short: boolean): Promise<void> {
  const f = await readFit(page);
  expect(Math.abs(f.slot.left - f.scene.left), `${at}: slot left`).toBeLessThanOrEqual(1);
  const want = short ? f.scene.right : f.scene.right - f.scenePadRight;
  expect(Math.abs(f.slot.right - want), `${at}: slot right ${f.slot.right} against ${want}`).toBeLessThanOrEqual(1);
  if (!short) return;
  expect(f.band, `${at}: band measured`).not.toBeNull();
  expect(f.talk!.right, `${at}: the talk trigger reaches past column 1 (${f.talk!.right})`).toBeGreaterThan(f.scene.right - f.scenePadRight - 360);
  expect(f.bars.length, `${at}: bar children measured`).toBeGreaterThan(0);
  for (const b of f.bars) {
    expect(b.top, `${at}: bar child top ${b.top} at or below the band bottom ${f.band!.bottom}`).toBeGreaterThanOrEqual(f.band!.bottom - 0.5);
    expect(b.right, `${at}: bar child right ${b.right} clear of the felt's rim`).toBeLessThanOrEqual(f.felt.left - RIM - VISIBLE_GAP + 0.5);
  }
}

/** SL4: the felt's painted size and top at the viewports the column is sized for. */
async function expectFeltSize(page: Page, at: string, want: { size: number; top: number }): Promise<void> {
  const f = await readFit(page);
  expect(Math.abs(f.felt.right - f.felt.left - want.size), `${at}: felt width ${f.felt.right - f.felt.left}`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(f.felt.bottom - f.felt.top - want.size), `${at}: felt height ${f.felt.bottom - f.felt.top}`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(f.felt.top - want.top), `${at}: felt top ${f.felt.top}`).toBeLessThanOrEqual(0.5);
}

/** Opens the talk picker on `page` and picks GG, waiting for the trigger to show it. */
async function sayGG(page: Page): Promise<void> {
  await page.locator("[data-talk-trigger]").click();
  await page.getByRole("dialog", { name: "Say something" }).getByRole("button", { name: "GG", exact: true }).click();
  await expect(page.locator("[data-talk-trigger]")).toHaveText("You said: GG", { timeout: 15_000 });
}

test("CL1 N=4 at 390x844 and 844x390, light and dark, talk unset then set, clears the header", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the phone project measures the phone viewports");
  const { players } = await reachHand(page, device, 4);
  const p = players[0]!;
  const sizes = [PHONE, LANDSCAPE] as const;
  for (const talk of ["unset", "set"] as const) {
    if (talk === "set") await sayGG(p);
    for (const scheme of ["light", "dark"] as const) {
      await p.emulateMedia({ colorScheme: scheme });
      for (const size of sizes) {
        await p.setViewportSize(size);
        await p.evaluate(() => window.scrollTo(0, 0));
        const at = `N=4 ${size.width}x${size.height} ${scheme} talk ${talk}`;
        await expectClear(p, at, { talk: true });
        const short = size === LANDSCAPE;
        await expectBandSpans(p, at, short);
        if (short) {
          await expectInsideViewport(p, at);
          await expectFeltSize(p, at, { size: 328, top: 56 });
        }
      }
    }
  }
});

test("CL1 N=4 at 1280x720, talk unset then set, clears the two-column header", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "desktop", "the desktop control");
  const { players } = await reachHand(page, device, 4, DESKTOP);
  const p = players[0]!;
  await expectClear(p, "N=4 1280x720 talk unset", { talk: true });
  await expectInsideViewport(p, "N=4 1280x720");
  await expectBandSpans(p, "N=4 1280x720", false);
  await expectFeltSize(p, "N=4 1280x720", { size: 360, top: 100 });
  await sayGG(p);
  await expectClear(p, "N=4 1280x720 talk set", { talk: true });
});

// CL2 and SL1 share one N=6 seeded hand (Q3): SL1 measures the fresh hand at the 844x390 landscape viewport with talk
// unset first, then CL2 returns to portrait for the talk-unset-then-set assertions, so neither step depends on the other's
// talk mutation.
test("CL2 and SL1 N=6 compact at 390x844 and 844x390: talk toggles clear the header, the landscape fit keeps the column 328 px", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the phone project measures the phone viewports");
  const { players } = await reachHand(page, device, 6);
  const p = players[0]!;
  await test.step("SL1 N=6 compact at 844x390 fits the viewport, the band spans, the column is 328 px", async () => {
    await p.setViewportSize(LANDSCAPE);
    await p.evaluate(() => window.scrollTo(0, 0));
    await expectClear(p, "N=6 844x390", { talk: true });
    await expectInsideViewport(p, "N=6 844x390");
    await expectBandSpans(p, "N=6 844x390", true);
    await expectFeltSize(p, "N=6 844x390", { size: 328, top: 56 });
  });
  await test.step("CL2 N=6 compact at 390x844, talk unset then set, clears the header", async () => {
    await p.setViewportSize(PHONE);
    await p.evaluate(() => window.scrollTo(0, 0));
    await expectClear(p, "N=6 390x844 talk unset", { talk: true });
    await expectBandSpans(p, "N=6 390x844", false);
    await sayGG(p);
    await expectClear(p, "N=6 390x844 talk set", { talk: true });
  });
});

test("CL1 the Spectating banner and the table keep the clearance for a seatless host at 390x844", async ({ page, device }, testInfo) => {
  onlyInProject(testInfo, "pixel", "the phone project measures the phone viewports");
  await seedTable(page, device, {
    seats: 4,
    target: 2,
    open: ["Maya"],
    prepare: (p) => p.setViewportSize(PHONE),
  });
  await page.getByRole("link", { name: "My seat" }).click();
  await page.getByRole("button", { name: "Leave game" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.locator('[data-screen="lobby"]')).toBeVisible();
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator('[data-screen="board"]')).toBeVisible({ timeout: 30_000 });
  await expectClear(page, "spectator board 390x844", { talk: false, banner: true });
});
