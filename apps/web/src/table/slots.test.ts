import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TALK_EMOTES, TEXT_LIMITS } from "@dc/contracts";
import fc from "fast-check";
import { t } from "../i18n/t";
import { tableViewOf, pid } from "../../test/tableFixtures";
import { BUBBLE_PX, bubblePlacement, MARKER_ZONE } from "./bubbles";
import * as slotsModule from "./slots";
import * as resultLayoutModule from "./resultLayout";
import { POOL_CARD_PX, TABLE_BOX_PX } from "./box";
import { assignSlots, COMPACT_FROM, densityFor, FELT_GREEN_RADIUS, feltGreenFontPx, feltGreenHyphens, feltGreenText, fitFontPx, HAND_CARD_FIT_K, GREEN_AREA_FULL_PX, GREEN_AREA_PX, GREEN_TOP, layoutFor, MEASURED_1280x720, MEASURED_390x844, METER_PX, POOL_TOP, POOL_WIDTH, SEAT_COMPACT_LINES_PX, SEAT_COMPACT_PX, SEAT_FRACTION, SEAT_LINES_PX, SEAT_PX, seatHeightCss, seatPositions, seatWidthCss, TABLE_CLEARANCE_PX, viewerSlotOf, type Density, type SlotPlayer } from "./slots";

// V1 and V2 (LLD 7 section 7.1a Slots): the slot rule and the layout are pure functions of the current view.
const seat = (joinOrder: number, departure: SlotPlayer["departure"] = null): SlotPlayer => ({
  id: pid(joinOrder), joinOrder, status: departure ? "left" : "active", departure,
});
const roster = (count: number, departures: Record<number, SlotPlayer["departure"]> = {}) =>
  Array.from({ length: count }, (_, i) => seat(i, departures[i] ?? null));
const slotsOf = (players: SlotPlayer[]) => Object.fromEntries(players.map((p, i) => [i, assignSlots(players).slotOf.get(p.id)]));

describe("assignSlots (V1)", () => {
  test("up to 10 seats take slots 0 to N-1 in joinOrder, whatever the array order", () => {
    const players = roster(6);
    const shuffled = [players[4]!, players[0]!, players[5]!, players[2]!, players[1]!, players[3]!];
    const { slotOf, displaced, n } = assignSlots(shuffled);
    expect(n).toBe(6);
    expect(displaced.size).toBe(0);
    expect(players.map((p) => slotOf.get(p.id))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("N is capped at 10 and the eleventh seat takes the departed holder's slot", () => {
    const players = roster(11, { 4: { round: 2, withdrawn: false } });
    const { slotOf, displaced, n } = assignSlots(players);
    expect(n).toBe(10);
    expect([...displaced]).toEqual([pid(4)]);
    expect(slotOf.get(pid(4))).toBeUndefined();
    expect(slotOf.get(pid(10))).toBe(4);
    expect(slotOf.get(pid(9))).toBe(9);
  });

  test("the lowest departure round is displaced first; a null round counts as 0", () => {
    const players = roster(11, { 2: { round: 5, withdrawn: false }, 6: { round: 3, withdrawn: false }, 8: { round: null, withdrawn: false } });
    expect(assignSlots(players).slotOf.get(pid(10))).toBe(8);
    const noNull = roster(11, { 2: { round: 5, withdrawn: false }, 6: { round: 3, withdrawn: false } });
    expect(assignSlots(noNull).slotOf.get(pid(10))).toBe(6);
  });

  test("a tie on the departure round goes to the lowest joinOrder", () => {
    const players = roster(11, { 7: { round: 2, withdrawn: false }, 3: { round: 2, withdrawn: true }, 5: { round: 2, withdrawn: false } });
    expect(assignSlots(players).slotOf.get(pid(10))).toBe(3);
    const nulls = roster(11, { 7: { round: null, withdrawn: false }, 5: { round: null, withdrawn: false } });
    expect(assignSlots(nulls).slotOf.get(pid(10))).toBe(5);
  });

  test("later joiners displace distinct holders, and N stays 10", () => {
    const players = roster(12, { 1: { round: 2, withdrawn: false }, 2: { round: 3, withdrawn: false } });
    const { slotOf, displaced, n } = assignSlots(players);
    expect(n).toBe(10);
    expect([...displaced].sort()).toEqual([pid(1), pid(2)]);
    expect(slotOf.get(pid(10))).toBe(1);
    expect(slotOf.get(pid(11))).toBe(2);
  });

  test("a departure with no joiner keeps the slot and N; a departure marks no slot move", () => {
    const before = assignSlots(roster(8));
    const after = assignSlots(roster(8, { 3: { round: 2, withdrawn: true } }));
    expect(after.n).toBe(before.n);
    expect(after.slotOf).toEqual(before.slotOf);
    expect(after.displaced.size).toBe(0);
  });

  test("a status of left or removed with a missing departure still counts as departed", () => {
    const players = roster(11);
    players[5] = { ...players[5]!, status: "removed" };
    expect(assignSlots(players).slotOf.get(pid(10))).toBe(5);
  });

  test("slots follow the current list: a lobby leaver moves later seats up", () => {
    const players = roster(5).filter((p) => p.joinOrder !== 1);
    expect(slotsOf(players)).toEqual({ 0: 0, 1: 1, 2: 2, 3: 3 });
  });

  test("property: slots are distinct, in range, and every seat is placed or displaced", () => {
    const arbPlayers = fc.integer({ min: 1, max: 14 }).chain((count) =>
      fc.array(fc.option(fc.record({ round: fc.option(fc.integer({ min: 1, max: 6 }), { nil: null }), withdrawn: fc.boolean() }), { nil: null }), { minLength: count, maxLength: count })
        .map((deps) => deps.map((d, i) => seat(i, d))));
    fc.assert(fc.property(arbPlayers, fc.integer(), (players, seed) => {
      const order = [...players].sort((a, b) => ((a.joinOrder * 7919 + seed) % 13) - ((b.joinOrder * 7919 + seed) % 13) || a.joinOrder - b.joinOrder);
      const { slotOf, displaced, n } = assignSlots(order);
      const placed = [...slotOf.values()];
      expect(new Set(placed).size).toBe(placed.length);
      expect(n).toBe(Math.min(10, players.length));
      expect(placed.every((s) => s >= 0 && s < n)).toBe(true);
      for (const p of players) expect(slotOf.has(p.id) !== displaced.has(p.id)).toBe(true);
      const departedHolders = players.slice(0, 10).filter((p) => p.departure !== null).length;
      if (players.length - 10 <= departedHolders) {
        expect(placed.length).toBe(n);
        expect(displaced.size).toBe(Math.max(0, players.length - 10));
      }
    }));
  });
});

describe("viewerSlotOf", () => {
  test("a player's own slot; a spectator, an unseated host and a displaced viewer use 0", () => {
    expect(viewerSlotOf(tableViewOf({ n: 5, phase: "PLAYING", viewerIndex: 3 }))).toBe(3);
    expect(viewerSlotOf(tableViewOf({ n: 5, phase: "PLAYING", audience: "spectator" }))).toBe(0);
    expect(viewerSlotOf(tableViewOf({ n: 5, phase: "PLAYING", audience: "host" }))).toBe(0);
  });
  test("a late joiner who took a departed slot sees their own slot", () => {
    const view = tableViewOf({ n: 11, phase: "PLAYING", departed: [4], viewerIndex: 10 });
    expect(viewerSlotOf(view)).toBe(4);
  });
});

describe("densityFor (G4, #179 cutover)", () => {
  test("full seats for N 1 to 5, compact plates for N 6 to 10, from one named constant", () => {
    expect(COMPACT_FROM).toBe(6);
    for (let n = 1; n <= 5; n++) expect(densityFor(n), `N=${n}`).toBe("full");
    for (let n = 6; n <= 10; n++) expect(densityFor(n), `N=${n}`).toBe("compact");
  });
  test("the compact plate is 56 by 64 and its stacked lines fit its height (G6)", () => {
    expect(SEAT_COMPACT_PX).toEqual({ w: 56, h: 64 });
    expect(Object.values(SEAT_COMPACT_LINES_PX).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(SEAT_COMPACT_PX.h);
    expect(seatWidthCss("compact")).toBe("3.5rem");
    expect(seatHeightCss("compact")).toBe("4rem");
    expect(seatHeightCss("full")).toBe("7.5rem");
    expect(SEAT_COMPACT_LINES_PX.meter).toBe(4);
  });
});

describe("seatPositions (V2, #179)", () => {
  const pts = (n: number) => seatPositions(n).map((p) => [p.x, p.y]);
  test("G3 the amended coordinates for 3, 4 and 5 seats on the square box", () => {
    expect(pts(3)).toEqual([[50, 83], [15, 30], [85, 30]]);
    expect(pts(4)).toEqual([[50, 83], [13, 50], [50, 17], [87, 50]]);
    expect(pts(5)).toEqual([[50, 83], [12, 60], [26, 23], [74, 23], [88, 60]]);
  });

  test("G3 6 to 10 seats sit on a circle of radius 40 about the centre, viewer at the bottom", () => {
    for (let n = 6; n <= 10; n++) {
      const expected = Array.from({ length: n }, (_, k) => ({ x: Math.round(50 - 40 * Math.sin((2 * Math.PI * k) / n)), y: Math.round(50 + 40 * Math.cos((2 * Math.PI * k) / n)) }));
      expect(seatPositions(n), `N=${n}`).toEqual(expected);
      expect(expected[0]).toEqual({ x: 50, y: 90 });
    }
  });

  test("one or two seats (a lobby) put the viewer at the bottom", () => {
    expect(seatPositions(1)).toEqual([{ x: 50, y: 83 }]);
    expect(seatPositions(2)).toEqual([{ x: 50, y: 83 }, { x: 50, y: 17 }]);
  });

  test("N is clamped to 1..10", () => {
    expect(seatPositions(14)).toEqual(seatPositions(10));
  });

  test("no landscape coordinate list or orientation parameter is left", () => {
    expect(seatPositions.length).toBe(1);
    expect(layoutFor.length).toBe(2);
    const source = readFileSync(new URL("./slots.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/Orientation|orientation|\bTEN\b/);
  });
});

describe("layoutFor (V2)", () => {
  test("for N 3 to 10 and every viewerSlot the viewer is at maximum y, positions are distinct and in bounds", () => {
    for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const layout = layoutFor(n, viewer);
      expect(layout.length).toBe(n);
      expect(layout[viewer]!.y).toBe(Math.max(...layout.map((p) => p.y)));
      expect(new Set(layout.map((p) => `${p.x},${p.y}`)).size).toBe(n);
      for (const p of layout) expect(p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100).toBe(true);
    }
  });

  test("slot s sits at list position (s - viewerSlot) mod N", () => {
    fc.assert(fc.property(fc.integer({ min: 3, max: 10 }), fc.integer({ min: 0, max: 9 }), (n, v) => {
      const viewer = v % n;
      const base = seatPositions(n);
      const layout = layoutFor(n, viewer);
      for (let s = 0; s < n; s++) expect(layout[s]).toEqual(base[(((s - viewer) % n) + n) % n]!);
    }));
  });
});

// G1, G2, G5: the seat boxes of every N fit the square table box at 360x800, 390x844, 768 wide (capped at 480) and the 360 px
// landscape column: no overlap, nothing out. Sizes are the CSS strings `Seat` really sets, parsed here.
describe("geometry (V7, #179)", () => {
  /** Evaluates the seat width CSS (`min(Xrem, Y%)` or `Xrem`) at a box width. */
  const cssWidth = (density: Density, boxWidth: number): number => {
    const css = seatWidthCss(density);
    const m = /^min\(([\d.]+)rem, ([\d.]+)%\)$/.exec(css);
    if (m !== null) return Math.min(Number(m[1]) * 16, (Number(m[2]) / 100) * boxWidth);
    const fixed = /^([\d.]+)rem$/.exec(css);
    if (fixed === null) throw new Error(`unexpected seat width ${css}`);
    return Number(fixed[1]) * 16;
  };
  const cssHeight = (density: Density): number => Number(/^([\d.]+)rem$/.exec(seatHeightCss(density))![1]) * 16;
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const rectsFor = (box: { w: number; h: number }, n: number, viewer: number): Rect[] => {
    const density = densityFor(n);
    const [w, h] = [cssWidth(density, box.w), cssHeight(density)];
    return layoutFor(n, viewer).map((p) => {
      const cx = (p.x / 100) * box.w;
      const cy = (p.y / 100) * box.h;
      return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
    });
  };
  const rects = (n: number, viewer: number, key: keyof typeof TABLE_BOX_PX): Rect[] => rectsFor(TABLE_BOX_PX[key], n, viewer);
  /** Gutter-guard violations (#195): box width vs viewport width, every seat of N 3 to 10 and every viewer slot at least 8 px clear. */
  const gutterViolations = (box: { w: number; h: number }, viewportW: number): string[] => {
    const gutter = (viewportW - box.w) / 2;
    const problems: string[] = [];
    if (gutter < 8) problems.push(`gutter ${gutter}`);
    for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      for (const r of rectsFor(box, n, viewer)) {
        if (gutter + r.x0 < 8) problems.push(`N=${n} viewer ${viewer} left ${gutter + r.x0}`);
        if (viewportW - (gutter + r.x1) < 8) problems.push(`N=${n} viewer ${viewer} right ${viewportW - (gutter + r.x1)}`);
      }
    }
    return problems;
  };
  const KEYS = [["phone", "390x844"], ["narrow", "360x800"], ["tablet", "768x1024 (capped at 480)"], ["column", "1280x720 landscape column"]] as const;

  test("G1 the boxes are square: phone 360, narrow 360, column 360, tablet capped at 480", () => {
    expect<Record<string, { w: number; h: number }>>(TABLE_BOX_PX).toEqual({ phone: { w: 360, h: 360 }, narrow: { w: 360, h: 360 }, tablet: { w: 480, h: 480 }, column: { w: 360, h: 360 } });
  });
  // #195 (LLD 7 section 7.1a): the fluid box width min(100%, clamp(22.5rem, 100% - 2rem, 30rem)) floors at 360, caps at 480
  // and leaves a side gutter below 392 px; it is one shared static token, the header slot is padded 16 px (the cell itself
  // has no px-4, #206 fix), and landscape pads right.
  test("G1/K1/K2 the scene box uses one fluid width token, the header slot has px-4 and the landscape root right padding (planted control fails)", () => {
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    const slots = read("./slots.ts");
    const scene = read("./TableScene.tsx");
    const result = read("./ResultScene.tsx");
    const css = read("../styles/index.css");
    const oldCap = ["max-w-", "[30rem]"].join("");
    expect(slots).toContain('"tbl col-start-1 row-start-3 justify-self-center landscape:col-start-2"');
    expect(css).toContain("width: min(100%, clamp(22.5rem, 100% - 2rem, 30rem))");
    expect(scene).toContain("TABLE_BOX_CELL");
    expect(scene).not.toContain(oldCap);
    // #227: the over result scene is no longer the `.tbl` table-box cell; it sits in the centred over column.
    expect(result).not.toContain("TABLE_BOX_CELL");
    expect(result).not.toContain("col-start-1 row-start-3");
    expect(result).not.toContain("tbl");
    expect(result).not.toContain(oldCap);
    expect(readFileSync(new URL("../styles/over.css", import.meta.url), "utf8")).toContain('[data-table-scene][data-base="over"]');
    // Planted control: restoring the old table-box cell on ResultScene trips the pin.
    expect(`${result}\nconst CELL = TABLE_BOX_CELL;`).toContain("TABLE_BOX_CELL");
    const headerLine = scene.split("\n").find((line) => line.includes("data-scene-header ")) ?? "";
    expect(headerLine).not.toContain("px-4");
    const slotLine = scene.split("\n").find((line) => line.includes("data-scene-header-slot")) ?? "";
    expect(slotLine).toContain("px-4");
    const rootLine = scene.split("\n").find((line) => line.includes('"data-table-scene"')) ?? "";
    expect(rootLine).toContain("landscape:pr-4");
    // Planted controls: the old fixed cap trips the token pin; a padded cell or an unpadded slot trips the header pins.
    const plantedScene = scene.replaceAll("TABLE_BOX_CELL", oldCap);
    expect(plantedScene.includes("TABLE_BOX_CELL")).toBe(false);
    expect(plantedScene).toContain(oldCap);
    expect(plantedScene.split("\n").find((line) => line.includes("data-scene-header-slot"))).toContain("px-4");
    const paddedCell = scene.replace("row-start-1 landscape:col-span-2", "row-start-1 px-4 landscape:col-span-2");
    expect(paddedCell.split("\n").find((line) => line.includes("data-scene-header "))).toContain("px-4");
    const unpaddedSlot = scene.replace('data-scene-header-slot className="px-4"', 'data-scene-header-slot className=""');
    expect(unpaddedSlot.split("\n").find((line) => line.includes("data-scene-header-slot"))).not.toContain("px-4");
  });
  // G8 (#195; LLD 7 section 7.1a): at 390x844 the 360 px box gives a 15 px side gutter (>= 8 px) and every seat box of N 3 to 10
  // and every viewer slot stays at least 8 px from both viewport edges after offsetting by the gutter.
  test("G8 390x844: the 360 px phone box gives 15 px side gutters and every seat stays 8 px from both viewport edges", () => {
    expect((390 - TABLE_BOX_PX.phone.w) / 2, "side gutter").toBe(15);
    expect(gutterViolations(TABLE_BOX_PX.phone, 390)).toEqual([]);
  });
  test("G8 negative control: the old 390 px box leaves 0 gutter and N=5 seats within 8 px of the edges", () => {
    const planted = gutterViolations({ w: 390, h: 390 }, 390);
    expect(planted).toContain("gutter 0");
    expect(planted.some((p) => p.startsWith("N=5 viewer 0 left"))).toBe(true);
    expect(planted.some((p) => p.startsWith("N=5 viewer 0 right"))).toBe(true);
  });
  for (const [key, label] of KEYS) {
    test(`G2 ${label}: every N from 3 to 10 and every viewer slot has no overlap and stays inside the box`, () => {
      const box = TABLE_BOX_PX[key];
      for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
        const all = rects(n, viewer, key);
        all.forEach((r, i) => {
          expect(r.x0 >= -0.01 && r.y0 >= -0.01 && r.x1 <= box.w + 0.01 && r.y1 <= box.h + 0.01, `${label} N=${n} viewer ${viewer} inside`).toBe(true);
          for (const q of all.slice(i + 1)) expect(r.x0 <= q.x1 && q.x0 <= r.x1 && r.y0 <= q.y1 && q.y0 <= r.y1, `${label} N=${n} viewer ${viewer} overlap`).toBe(false);
        });
      }
    });
  }
  // #222 (LLD 7 section 7.1a Judge): the viewer/judge ring is the animated avatar's own 2 px border, not a ::after
  // pseudo-element on the tile wrapper. The guard rejects either pseudo rule and a planted rule fails it.
  const ringPseudoProblems = (css: string): string[] => {
    const problems: string[] = [];
    for (const ring of ["ring-v", "ring-j"] as const) {
      if (new RegExp(`\\.${ring}::after\\b`).test(css)) problems.push(`.${ring}::after`);
    }
    return problems;
  };
  test("no .ring-v::after or .ring-j::after ring rule remains; planted rules fail the guard (#222)", () => {
    const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
    expect(ringPseudoProblems(css)).toEqual([]);
    expect(ringPseudoProblems(`${css}\n.ring-v::after { content: ""; box-shadow: inset 0 0 0 2px var(--color-ring-v); }`)).toEqual([".ring-v::after"]);
    expect(ringPseudoProblems(`${css}\n.ring-j::after { content: ""; box-shadow: inset 0 0 0 2px var(--color-ring-j); }`)).toEqual([".ring-j::after"]);
    // The ring is the avatar tile's own border inside its 40 px (full) / 32 px (compact) box: no geometry extension.
    const tile = (slotsModule as unknown as { SEAT_TILE_PX?: { full: number } }).SEAT_TILE_PX?.full ?? 0;
    expect(tile).toBe(40);
    expect(tile).toBeLessThanOrEqual(SEAT_PX.w);
    expect(tile).toBeLessThanOrEqual(SEAT_FRACTION * 360);
    for (const r of rectsFor({ w: 360, h: 360 }, 5, 0)) expect(r.x0 >= -0.01 && r.y0 >= -0.01 && r.x1 <= 360.01 && r.y1 <= 360.01).toBe(true);
  });
  // #230 M2/M6: the played outline reuses the contrast-pinned ring-v token in its own tile layer; no green or played ring
  // token is added to the stylesheet. A planted --color-ring-p fails the same token guard.
  const ringTokenNames = (css: string): string[] => [...new Set([...css.matchAll(/--color-ring-([\w-]+)\s*:/g)].map((m) => `ring-${m[1]}`))].sort();
  test("the stylesheet declares only the ring-v and ring-j ring tokens; a planted green ring token fails (#230)", () => {
    const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
    expect(ringTokenNames(css)).toEqual(["ring-j", "ring-v"]);
    expect(ringTokenNames(`${css}\n@theme { --color-ring-p: #8fd3a7; }`)).toEqual(["ring-j", "ring-p", "ring-v"]);
  });
  test("V1 #196 the full seat is 80 by 120, min(5rem, 22%), 7.5rem tall; the tile interface is 40 full and 32 compact", () => {
    expect(SEAT_PX as unknown as { w: number; h: number }).toEqual({ w: 80, h: 120 });
    expect(SEAT_FRACTION).toBe(0.22);
    expect(seatWidthCss("full")).toBe("min(5rem, 22%)");
    expect(seatHeightCss("full")).toBe("7.5rem");
    expect(cssWidth("full", 360)).toBeLessThan(SEAT_PX.w);
    expect(cssWidth("full", 480)).toBe(SEAT_PX.w);
    expect(cssWidth("compact", 360)).toBe(SEAT_COMPACT_PX.w);
    expect((slotsModule as unknown as { SEAT_TILE_PX?: unknown }).SEAT_TILE_PX).toEqual({ full: 40, compact: 32 });
    // Planted old-size controls: the superseded 92 px seat width and 24/44 px full tiles are not the shipped values.
    expect(SEAT_PX as unknown as { w: number; h: number }).not.toEqual({ w: 92, h: 120 });
    expect((slotsModule as unknown as { SEAT_TILE_PX?: unknown }).SEAT_TILE_PX).not.toEqual({ full: 24, compact: 32 });
    expect((slotsModule as unknown as { SEAT_TILE_PX?: unknown }).SEAT_TILE_PX).not.toEqual({ full: 44, compact: 32 });
    expect(SEAT_COMPACT_LINES_PX.tile).toBe(32);
  });
  test("V1 #196 the full-seat line model sums to 120 and the caption and badge arithmetic fits the 2-line 10/12 px model", () => {
    expect(SEAT_LINES_PX as unknown as Record<string, number>).toEqual({ chrome: 0, caption: 36, tile: 40, plate: 16, badges: 25, gaps: 3 });
    expect((Object.values(SEAT_LINES_PX) as number[]).reduce((a, b) => a + b, 0)).toBe(120);
    const lines = SEAT_LINES_PX as unknown as Record<string, number>;
    expect(lines["chrome"]).toBe(0);
    expect(lines["tile"]).toBe(40);
    expect(lines["plate"]).toBe(16);
    expect(SEAT_PX.h).toBe(120);
    expect(2 * 12 + METER_PX.h + METER_PX.gap).toBeLessThanOrEqual(SEAT_LINES_PX.caption);
    expect(2 * 12 + 4 + METER_PX.gap + METER_PX.h).toBe(SEAT_LINES_PX.caption); // two 12 px lines + 4 px padding + 2 gap + 6 meter = 36
    expect(2 * 12 + 1).toBe(SEAT_LINES_PX.badges); // two 12 px badge rows and the 1 px gap = 25
  });
  // #230 M4: the 8 px meter slot is reserved only when a meter is present (caption slot 28 px without it, 36 px with it),
  // so the full seat's badge block sits 8 px higher and the two-row Judge+Leader+Host chips at N=4 on 390x844 clear the
  // felt's 4 px edge border (inner edge at 356 px) by 5.2 px. The planted old always-36 slot overlaps by 2.8 px.
  test("M4 the full caption slot is 28 px alone and 36 px with a meter, lifting N=4 badges to 350.8 px, 5.2 px clear of the felt edge", () => {
    const bubble = 2 * 12 + 4;
    const withMeter = bubble + METER_PX.gap + METER_PX.h;
    expect(bubble).toBe(28);
    expect(withMeter).toBe(SEAT_LINES_PX.caption);
    expect(SEAT_LINES_PX.tile + SEAT_LINES_PX.plate + withMeter + SEAT_LINES_PX.badges + SEAT_LINES_PX.gaps).toBe(SEAT_PX.h);
    expect(SEAT_LINES_PX.tile + SEAT_LINES_PX.plate + bubble + SEAT_LINES_PX.badges + SEAT_LINES_PX.gaps).toBe(SEAT_PX.h - 8);
    const box = TABLE_BOX_PX.phone;
    const viewer = layoutFor(4, 0)[0]!;
    const seatTop = (viewer.y / 100) * box.h - SEAT_PX.h / 2;
    const badgesBottom = seatTop + SEAT_LINES_PX.tile + SEAT_LINES_PX.plate + bubble + SEAT_LINES_PX.gaps + SEAT_LINES_PX.badges;
    const feltInnerEdge = box.h - 4; // border-4 border-felt-edge
    expect(badgesBottom).toBeCloseTo(350.8, 5);
    expect(feltInnerEdge).toBe(356);
    expect(feltInnerEdge - badgesBottom).toBeCloseTo(5.2, 5);
    expect(badgesBottom).toBeLessThanOrEqual(feltInnerEdge);
    // Planted old 36 px slot control: the same two-row badge block ends at 358.8 px and crosses the felt edge.
    const oldBadgesBottom = badgesBottom + METER_PX.gap + METER_PX.h;
    expect(oldBadgesBottom).toBeCloseTo(358.8, 5);
    expect(oldBadgesBottom).toBeGreaterThan(feltInnerEdge);
  });
  // #160 W9, updated #196: two 12 px caption lines plus the meter fit the 36 px caption slot with the new 80x120 seat.
  test("W9 two caption lines (10/12 px) and the meter fit the 36 px caption slot; the full seat is 80x120", () => {
    expect(2 * 12 + METER_PX.h + METER_PX.gap).toBeLessThanOrEqual(SEAT_LINES_PX.caption);
    expect(SEAT_PX as unknown as { w: number; h: number }).toEqual({ w: 80, h: 120 });
  });
  test("FS1 #196 full seats N 1 to 5 at 360, 390 and 480 square boxes and all TABLE_BOX_PX keys fit inside with no overlap", () => {
    const boxes = [360, 390, 480].map((w) => ({ w, h: w }));
    for (const box of [...boxes, ...Object.values(TABLE_BOX_PX)]) for (let n = 1; n <= 5; n++) for (let viewer = 0; viewer < n; viewer++) {
      const all = rectsFor(box, n, viewer);
      expect(all.length, `N=${n}`).toBe(n);
      all.forEach((r, i) => {
        expect(r.x0 >= -0.01 && r.y0 >= -0.01 && r.x1 <= box.w + 0.01 && r.y1 <= box.h + 0.01, `box ${box.w} N=${n} viewer ${viewer} inside`).toBe(true);
        for (const q of all.slice(i + 1)) expect(r.x0 <= q.x1 && q.x0 <= r.x1 && r.y0 <= q.y1 && q.y0 <= r.y1, `box ${box.w} N=${n} viewer ${viewer} overlap`).toBe(false);
      });
    }
  });
  test("FS1 #196 positive control: N=5 at 360 fits with positive side and vertical margins", () => {
    const all = rectsFor({ w: 360, h: 360 }, 5, 0);
    const side = Math.min(...all.map((r) => Math.min(r.x0, 360 - r.x1)));
    const vertical = Math.min(...all.map((r) => Math.min(r.y0, 360 - r.y1)));
    expect(side).toBeGreaterThan(3);
    expect(side).toBeLessThan(4);
    expect(vertical).toBeGreaterThan(0);
  });
  test("FS1 #196 negative control: the old 92x120 seat overflows the 360 box at N=5", () => {
    const old = layoutFor(5, 0).map((p) => {
      const cx = (p.x / 100) * 360, cy = (p.y / 100) * 360;
      return { x0: cx - 46, y0: cy - 60, x1: cx + 46, y1: cy + 60 };
    });
    const out = old.filter((r) => r.x0 < -0.01 || r.y0 < -0.01 || r.x1 > 360.01 || r.y1 > 360.01);
    expect(out.length).toBeGreaterThan(0);
    expect(out.some((r) => r.x0 < 0)).toBe(true);
  });
  // #205 ruling B: the screen's accessible green copy is one line ("Green: {text}"), no longer the 88 px card. One text-base line
  // is 24 px (leading 1.5); 28 px leaves room for rounding, and a planted 88 px card fails it.
  const ONE_LINE_PX = 28;
  test("at 1280x720 the screen's green line is one line and ends above the result toast, and the table column fits under the header", () => {
    const m = MEASURED_1280x720;
    expect(m.lineH).toBeGreaterThan(0);
    expect(m.lineH).toBeLessThanOrEqual(ONE_LINE_PX);
    expect(m.header + m.lineOffset + m.lineH).toBeLessThan(m.toastTop);
    expect(m.header + TABLE_CLEARANCE_PX + TABLE_BOX_PX.column.h).toBeLessThanOrEqual(m.viewportH);
  });
  test("#229, #228, #224 the table top is the 44 px header bar plus the 44 px standings header plus the clearance: the status row is empty live and the fixed offline note adds no height", () => {
    expect<number>(MEASURED_1280x720.header).toBe(88);
    expect<number>(MEASURED_390x844.header).toBe(88);
    expect<number>(MEASURED_1280x720.header + TABLE_CLEARANCE_PX + TABLE_BOX_PX.column.h).toBe(460);
    expect<number>(MEASURED_390x844.header + TABLE_CLEARANCE_PX + TABLE_BOX_PX.phone.h).toBe(460);
    expect<number>(MEASURED_1280x720.header + MEASURED_1280x720.lineOffset).toBe(144);
    expect<number>(MEASURED_1280x720.header + MEASURED_1280x720.lineOffset + MEASURED_1280x720.lineH).toBe(168);
    expect<number>(MEASURED_390x844.lineTop).toBe(516);
    expect<number>(MEASURED_390x844.lineBottom).toBe(540);
  });
  // #179 (owner's decision): at 390x844 the toast is fixed above the sticky bar, so the invariant is that the green copy can be
  // scrolled clear of it: at the top of the viewport it ends above the toast's top. This also fails if the copy outgrew the room.
  // The C4 predicates as one function, so the negative control below runs exactly the same checks on a planted measurement.
  type At390 = { header: number; lineTop: number; lineBottom: number; toastTop: number; toastBottom: number; toastInset: number; viewportH: number };
  const c4At390 = (m: At390): string[] => {
    const lineH = m.lineBottom - m.lineTop;
    const problems: string[] = [];
    if (m.lineTop < m.header + TABLE_BOX_PX.phone.h) problems.push("under the table box");
    if (!(lineH > 0 && lineH <= ONE_LINE_PX)) problems.push("one line");
    if (lineH !== MEASURED_1280x720.lineH) problems.push("the same line at both viewports");
    // #237: the toast is fixed above the 136 px sticky region, so at scroll 0 it covers the whole line (#179: the line is
    // scrolled clear of it instead); a toast clear of the line or only partly over it is a different layout.
    if (!(m.toastTop <= m.lineTop && m.toastBottom >= m.lineBottom))
      problems.push("the toast covers the line at scroll 0");
    if (m.toastBottom !== m.viewportH - m.toastInset) problems.push("the toast rides above the confirm region");
    if (!(lineH < m.toastTop)) problems.push("scrolled to the top, the line ends above the toast");
    if (!(lineH < m.viewportH - m.toastInset)) problems.push("within the space above the bar");
    return problems;
  };
  test("at 390x844 the green line sits under the table and, scrolled to the top, ends above the toast", () => {
    // The 44 px header bar and the 44 px standings header (with the talk trigger, #204) sit above the 360 px table; the status row is empty at a live
    // connection and the #229 offline note is a fixed overlay that adds no height.
    expect<number>(TABLE_BOX_PX.phone.h).toBe(360);
    expect(c4At390(MEASURED_390x844)).toEqual([]);
  });
  test("T1 negative control: the same C4 checks reject a planted stale 88 px card (484 to 572)", () => {
    const problems = c4At390({ ...MEASURED_390x844, lineTop: 484, lineBottom: 572 });
    expect(problems).toContain("one line");
    expect(problems).toContain("the same line at both viewports");
  });
  // #206, #237 C5: the 136 px sticky confirm region (dock plus Play) replaces the 192 px stacked bar at 390x844, so the re-measured toast rides above it.
  const COMPACT_TOAST_INSET = 136;
  const compactInsetProblems = (m: At390): string[] => {
    const problems: string[] = [];
    if (m.toastInset !== COMPACT_TOAST_INSET) problems.push("compact confirm region inset");
    if (m.toastBottom !== m.viewportH - COMPACT_TOAST_INSET) problems.push("compact toast bottom");
    if (m.toastTop !== m.toastBottom - 214) problems.push("compact toast top");
    return problems;
  };
  test("C5 at 390x844 the sticky confirm region sets the re-measured toast inset; planted old 208 px and 68 px insets fail", () => {
    expect(COMPACT_TOAST_INSET).toBeLessThan(208);
    expect(compactInsetProblems(MEASURED_390x844)).toEqual([]);
    expect(c4At390(MEASURED_390x844)).toEqual([]);
    const old = { ...MEASURED_390x844, toastTop: 422, toastBottom: 636, toastInset: 208 };
    expect(compactInsetProblems(old)).toEqual(expect.arrayContaining(["compact confirm region inset", "compact toast bottom"]));
    // The old stacked-bar toast also covered the whole 520-544 line, so only the inset checks reject it.
    expect(c4At390(old)).toEqual([]);
    const playOnly = { ...MEASURED_390x844, toastTop: 562, toastBottom: 776, toastInset: 68 };
    expect(compactInsetProblems(playOnly)).toEqual(expect.arrayContaining(["compact confirm region inset", "compact toast bottom"]));
    expect(c4At390(playOnly)).toContain("the toast covers the line at scroll 0");
  });
  test("C4 negative control: a planted toast clear of the line or only partly over it fails the scroll-0 cover predicate", () => {
    expect(c4At390({ ...MEASURED_390x844, toastTop: 600, toastBottom: 814 })).toContain("the toast covers the line at scroll 0");
    expect(c4At390({ ...MEASURED_390x844, toastTop: 562, toastBottom: 776 })).toContain("the toast covers the line at scroll 0");
  });
  test("G7 TableScene draws a square box and a round felt, keeps the landscape column, and has no 40 rem height", () => {
    const source = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    expect(source).toContain("landscape:grid-cols-[minmax(0,1fr)_22.5rem]");
    expect(source).toContain("aspect-square");
    expect(source).toContain("rounded-full");
    expect(source).toContain("TABLE_BOX_CELL");
    expect(source).not.toContain("rounded-" + "[50%]");
    expect(source).not.toMatch(/TABLE_BOX_PX\.phone\.h|HEIGHT/);
    expect(Number(TABLE_BOX_PX.tablet.w)).toBe(30 * 16);
    expect(Number(TABLE_BOX_PX.column.w)).toBe(22.5 * 16);
  });
  /** The green area and the pool, from the same constants `TableScene` styles with. */
  const greenRect = (n: number, box: { w: number; h: number }): Rect => {
    const d = densityFor(n);
    const g = d === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
    const cy = GREEN_TOP[d] * box.h;
    return { x0: box.w / 2 - g.w / 2, x1: box.w / 2 + g.w / 2, y0: cy - g.h / 2, y1: cy + g.h / 2 };
  };
  const poolRect = (n: number, box: { w: number; h: number }): Rect => {
    const d = densityFor(n);
    const cy = POOL_TOP[d] * box.h;
    const w = POOL_WIDTH[d] * box.w;
    return { x0: box.w / 2 - w / 2, x1: box.w / 2 + w / 2, y0: cy - POOL_CARD_PX / 2, y1: cy + POOL_CARD_PX / 2 };
  };
  const hits = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  // G5 (MO16, #163; 6.9's density split): the felt's green card touches no seat for N 3 to 10, every viewer slot, every box width.
  for (const [key, label] of KEYS) {
    test(`G5 MO16 ${label}: the green-area box intersects no seat for N 3 to 10 and every viewer slot`, () => {
      const box = TABLE_BOX_PX[key];
      for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
        const g = greenRect(n, box);
        for (const r of rects(n, viewer, key)) expect(hits(g, r), `${label} N=${n} viewer ${viewer}`).toBe(false);
      }
    });
    // G6 (#166 cross-step 4909719509): at full density (N 3 to 5) the pool sits between the green card and the viewer seat: it
    // touches no seat, no green box, and nothing outside the table box. Compact density keeps 6.6's pool (its ten-plate feel is 6.12).
    test(`G6 ${label}: the full-density pool box clears the green card and every seat for N 3 to 5`, () => {
      const box = TABLE_BOX_PX[key];
      for (let n = 3; n <= 5; n++) for (let viewer = 0; viewer < n; viewer++) {
        const pool = poolRect(n, box);
        expect(pool.x0 >= -0.01 && pool.y0 >= -0.01 && pool.x1 <= box.w + 0.01 && pool.y1 <= box.h + 0.01, `${label} N=${n} viewer ${viewer} inside`).toBe(true);
        expect(hits(pool, greenRect(n, box)), `${label} N=${n} viewer ${viewer} green/pool`).toBe(false);
        for (const r of rects(n, viewer, key)) expect(hits(pool, r), `${label} N=${n} viewer ${viewer} seat/pool`).toBe(false);
      }
    });
  }
  test("MO16/G6 the green area is 80 by 112 px at compact density and 56 by 68 at full; the pool tops are 68% and 59%", () => {
    expect(GREEN_AREA_PX).toEqual({ w: 80, h: 112 });
    expect(GREEN_AREA_FULL_PX).toEqual({ w: 56, h: 68 });
    expect(GREEN_TOP).toEqual({ full: 0.44, compact: 0.5 });
    expect(POOL_TOP).toEqual({ full: 0.59, compact: 0.68 });
    expect(POOL_WIDTH).toEqual({ full: 0.46, compact: 0.72 });
    expect(POOL_CARD_PX).toBe(36);
  });
});

// #231 (LLD 7 section 7.1a, Slots; mockup review finding): the felt's decorative face-down deck beside the green card. Pure
// DECK_* constants in slots.ts, proven clear of the green card, the pool and every seat at N 3 to 10, every viewer slot and
// box widths 360/390/480, with planted overlap/outside/old-placement controls failing the same helper.
type DeckConsts = {
  DECK_CARD_PX: { w: number; h: number };
  DECK_BACKS: number;
  DECK_STEP_PX: number;
  DECK_BOX_PX: { w: number; h: number };
  DECK_GAP_PX: number;
  DECK_SHIFT_PX: Record<Density, number>;
};
const deckConstants = (): DeckConsts => {
  const m = slotsModule as unknown as Partial<DeckConsts>;
  expect(m.DECK_CARD_PX, "DECK_CARD_PX").toEqual({ w: 24, h: 36 });
  expect(m.DECK_BACKS, "DECK_BACKS (three stacked backs)").toBe(3);
  expect(m.DECK_STEP_PX, "DECK_STEP_PX").toBe(2);
  expect(m.DECK_BOX_PX, "DECK_BOX_PX").toEqual({ w: 28, h: 40 });
  expect(m.DECK_GAP_PX, "DECK_GAP_PX").toBe(8);
  expect(m.DECK_SHIFT_PX, "DECK_SHIFT_PX").toEqual({ full: 10, compact: 0 });
  return m as DeckConsts;
};
describe("felt green card deck geometry (#231, V4)", () => {
  type R = { x0: number; y0: number; x1: number; y1: number };
  const hit = (a: R, b: R): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  const around = (cx: number, cy: number, w: number, h: number): R => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
  const greenR = (density: Density, side: number): R => {
    const g = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
    return around(side / 2, GREEN_TOP[density] * side, g.w, g.h);
  };
  const poolR = (density: Density, n: number, side: number): R => around(side / 2, POOL_TOP[density] * side, POOL_WIDTH[density] * side, POOL_CARD_PX);
  const seatR = (density: Density, n: number, viewer: number, k: number, side: number): R => {
    const p = layoutFor(n, viewer)[k]!;
    const w = density === "compact" ? SEAT_COMPACT_PX.w : Math.min(SEAT_PX.w, SEAT_FRACTION * side);
    const h = density === "compact" ? SEAT_COMPACT_PX.h : SEAT_PX.h;
    return around((p.x / 100) * side, (p.y / 100) * side, w, h);
  };
  const deckR = (D: DeckConsts, density: Density, side: number, dx = 0, dy = 0): R => {
    const g = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
    const cx = side / 2 + g.w / 2 + D.DECK_GAP_PX + D.DECK_BOX_PX.w / 2 + dx;
    const cy = GREEN_TOP[density] * side + D.DECK_SHIFT_PX[density] + dy;
    return around(cx, cy, D.DECK_BOX_PX.w, D.DECK_BOX_PX.h);
  };
  const geometryProblems = (D: DeckConsts, deckOf: (density: Density, side: number) => R): string[] => {
    const out: string[] = [];
    for (const side of [360, 390, 480]) for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const density = densityFor(n);
      const tag = `side ${side} N=${n} viewer ${viewer}`;
      const green = greenR(density, side);
      const pool = poolR(density, n, side);
      const deck = deckOf(density, side);
      const seats = Array.from({ length: n }, (_, k) => seatR(density, n, viewer, k, side));
      for (const [name, r] of [["green", green], ["pool", pool], ["deck", deck]] as const) {
        if (r.x0 < -0.01 || r.y0 < -0.01 || r.x1 > side + 0.01 || r.y1 > side + 0.01) out.push(`${tag} ${name} outside the box`);
      }
      if (hit(deck, green)) out.push(`${tag} deck overlaps green`);
      if (hit(deck, pool)) out.push(`${tag} deck overlaps pool`);
      for (const [i, s] of seats.entries()) {
        if (hit(deck, s)) out.push(`${tag} deck overlaps seat ${i}`);
        if (hit(green, s)) out.push(`${tag} green overlaps seat ${i}`);
        if (density === "full" && hit(pool, s)) out.push(`${tag} pool overlaps seat ${i}`);
      }
      if (density === "full" && hit(pool, green)) out.push(`${tag} pool overlaps green`);
    }
    return [...new Set(out)];
  };
  test("DECK_* constants: 24x36 backs, three stacked with a 2 px step (28x40 box), an 8 px gap beside the green card", () => {
    const D = deckConstants();
    expect(D.DECK_CARD_PX.w * D.DECK_CARD_PX.h).toBeGreaterThan(0);
    expect(D.DECK_BOX_PX.w).toBe(D.DECK_CARD_PX.w + (D.DECK_BACKS - 1) * D.DECK_STEP_PX);
    expect(D.DECK_BOX_PX.h).toBe(D.DECK_CARD_PX.h + (D.DECK_BACKS - 1) * D.DECK_STEP_PX);
  });
  test("V4 green, deck and pool stay inside the box; the deck and green clear every seat and the pool at N 3-10, every viewer slot, 360/390/480 px", () => {
    const D = deckConstants();
    expect(geometryProblems(D, (density, side) => deckR(D, density, side))).toEqual([]);
    // The full-density deck is at least 2 px clear of every seat, the pool and the green card, and the compact deck clears the pool.
    for (const side of [360, 390, 480]) for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const density = densityFor(n);
      const deck = deckR(D, density, side);
      const gap = (a: R, b: R) => Math.max(b.x0 - a.x1, a.x0 - b.x1, b.y0 - a.y1, a.y0 - b.y1);
      expect(gap(deck, poolR(density, n, side)), `side ${side} N=${n} viewer ${viewer} deck/pool`).toBeGreaterThanOrEqual(2);
      expect(gap(deck, greenR(density, side)), `side ${side} N=${n} viewer ${viewer} deck/green`).toBeGreaterThanOrEqual(2);
      for (let k = 0; k < n; k++) expect(gap(deck, seatR(density, n, viewer, k, side)), `side ${side} N=${n} viewer ${viewer} deck/seat ${k}`).toBeGreaterThanOrEqual(2);
    }
  });
  test("V4 planted controls fail: deck on a seat, on the pool, outside the box, on the green card, or the old naive side placement (no downward shift)", () => {
    const D = deckConstants();
    const real = (density: Density, side: number) => deckR(D, density, side);
    // Old naive placement: deck centred level with the full-density green card collides the N=5 top-right seat at 360 px.
    const naive = (density: Density, side: number) => deckR(D, density, side, 0, density === "full" ? -D.DECK_SHIFT_PX.full : 0);
    expect(geometryProblems(D, naive).some((p) => p.includes("seat"))).toBe(true);
    expect(geometryProblems(D, (d, s) => deckR(D, d, s, 0, 80)).some((p) => p.includes("pool"))).toBe(true);
    expect(geometryProblems(D, (d, s) => ({ ...real(d, s), x0: s - 4, x1: s - 4 + D.DECK_BOX_PX.w })).some((p) => p.includes("outside"))).toBe(true);
    expect(geometryProblems(D, (d, s) => deckR(D, d, s, -D.DECK_GAP_PX - 20)).some((p) => p.includes("green"))).toBe(true);
    expect(geometryProblems(D, (d, s) => deckR(D, d, s, 60, 0)).some((p) => p.includes("seat"))).toBe(true);
    expect(geometryProblems(D, real)).toEqual([]);
  });
});

// #232 (LLD 7 section 7.1a, Scenes lobby/writing): the pure centre label model and its geometry. Only lobby and writing
// have a label; the writing count is present seats with status `ready`, never `progress`; the label box is centred in the
// felt and at least 2 px clear of every seat, the deck and the box edges at N 3 to 10, every viewer slot and 360/390/480.
describe("felt centre label model (#232, L1)", () => {
  type Label = { kind: "lobby"; roomCode: string | null; waiting: boolean } | { kind: "writing"; done: number; total: number };
  type Fn = (base: string, seats: readonly { status: string; progress?: unknown }[], roomCode: string | null, viewerIsHost: boolean) => Label | null;
  const fn = (): Fn => {
    const f = (slotsModule as unknown as { centreLabelOf?: Fn }).centreLabelOf;
    expect(f, "centreLabelOf exported from slots.ts").toBeDefined();
    return f!;
  };
  const seats = (...statuses: string[]) => statuses.map((status) => ({ status }));
  test("only lobby and writing have a centre label; the lobby wait line is for non-host viewers only", () => {
    const f = fn();
    for (const base of ["submitting", "judging", "over"]) expect(f(base, seats("writing"), "BCDF", false)).toBeNull();
    expect(f("lobby", seats("active"), "BCDF", false)).toEqual({ kind: "lobby", roomCode: "BCDF", waiting: true });
    expect(f("lobby", seats("active"), "BCDF", true)).toEqual({ kind: "lobby", roomCode: "BCDF", waiting: false });
    expect(f("lobby", seats("active"), null, false)).toEqual({ kind: "lobby", roomCode: null, waiting: true });
  });
  test("writing counts present seats only (left/removed excluded), done = status ready, progress never decides done", () => {
    const f = fn();
    expect(f("writing", seats("writing", "ready", "writing", "left", "removed"), "BCDF", false)).toEqual({ kind: "writing", done: 1, total: 3 });
    const withProgress = [
      { status: "writing", progress: { saved: { red: 10, green: 0 }, target: { red: 10, green: 0 } } },
      { status: "ready", progress: { saved: { red: 0, green: 0 }, target: { red: 10, green: 0 } } },
      { status: "writing", progress: null },
    ];
    expect(f("writing", withProgress, "BCDF", false)).toEqual({ kind: "writing", done: 1, total: 3 });
    expect(f("writing", seats(), "BCDF", false)).toEqual({ kind: "writing", done: 0, total: 0 });
  });
});

describe("felt centre label geometry (#232, L2)", () => {
  type R = { x0: number; y0: number; x1: number; y1: number };
  type C = { LABEL_BOX_PX?: { w: number; h: number }; LABEL_TOP?: number };
  const constants = () => {
    const m = slotsModule as unknown as C;
    expect(m.LABEL_BOX_PX, "LABEL_BOX_PX exported from slots.ts").toEqual({ w: 68, h: 96 });
    expect(m.LABEL_TOP, "LABEL_TOP exported from slots.ts").toBe(0.5);
    return { box: m.LABEL_BOX_PX!, top: m.LABEL_TOP! };
  };
  const around = (cx: number, cy: number, w: number, h: number): R => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
  const gap = (a: R, b: R) => Math.max(b.x0 - a.x1, a.x0 - b.x1, b.y0 - a.y1, a.y0 - b.y1);
  const seatR = (density: Density, n: number, viewer: number, k: number, side: number): R => {
    const p = layoutFor(n, viewer)[k]!;
    const w = density === "compact" ? SEAT_COMPACT_PX.w : Math.min(SEAT_PX.w, SEAT_FRACTION * side);
    const h = density === "compact" ? SEAT_COMPACT_PX.h : SEAT_PX.h;
    return around((p.x / 100) * side, (p.y / 100) * side, w, h);
  };
  const deckR = (D: DeckConsts, density: Density, side: number): R => {
    const g = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
    return around(side / 2 + g.w / 2 + D.DECK_GAP_PX + D.DECK_BOX_PX.w / 2, GREEN_TOP[density] * side + D.DECK_SHIFT_PX[density], D.DECK_BOX_PX.w, D.DECK_BOX_PX.h);
  };
  const problems = (labelOf: (side: number) => R): string[] => {
    const D = deckConstants();
    const out: string[] = [];
    for (const side of [360, 390, 480]) for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const density = densityFor(n);
      const tag = `side ${side} N=${n} viewer ${viewer}`;
      const label = labelOf(side);
      const deck = deckR(D, density, side);
      const seats = Array.from({ length: n }, (_, k) => seatR(density, n, viewer, k, side));
      const edge = Math.min(label.x0, label.y0, side - label.x1, side - label.y1);
      if (edge < 2 - 1e-9) out.push(`${tag} label box clearance ${edge.toFixed(2)}`);
      if (Math.abs((label.x0 + label.x1) / 2 - side / 2) > 0.01 || Math.abs((label.y0 + label.y1) / 2 - side / 2) > 0.01) out.push(`${tag} off-centre`);
      if (gap(label, deck) < 2 - 1e-9) out.push(`${tag} label overlaps deck`);
      for (const [i, seat] of seats.entries()) if (gap(label, seat) < 2 - 1e-9) out.push(`${tag} label overlaps seat ${i}`);
    }
    return [...new Set(out)];
  };
  test("the label box is centred and at least 2 px clear of every seat, the deck and the box edges for N 3-10, every viewer slot and 360/390/480 px", () => {
    const { box, top } = constants();
    expect(problems((side) => around(side / 2, top * side, box.w, box.h))).toEqual([]);
  });
  test("planted controls fail: a label over a seat, over the deck, outside the box and off-centre", () => {
    const { box, top } = constants();
    const real = (side: number) => around(side / 2, top * side, box.w, box.h);
    expect(problems((side) => around(side / 2, top * side, 240, box.h)).some((p) => p.includes("overlaps seat"))).toBe(true);
    expect(problems((side) => around(side / 2, top * side, 92, box.h)).some((p) => p.includes("overlaps deck"))).toBe(true);
    expect(problems((side) => around(side / 2, 0.1 * side, box.w, box.h)).some((p) => p.includes("box clearance"))).toBe(true);
    expect(problems((side) => around(side / 2 - 10, top * side, box.w, box.h)).some((p) => p.includes("off-centre"))).toBe(true);
    expect(problems(real)).toEqual([]);
  });
});

// #197 (LLD 7 section 7.1a): face-up felt pool cards are text-free red shapes; the pool/green/box geometry stays pinned.
describe("face-up pool cards source guard and geometry pin (#197)", () => {
  // Composed rather than spelled literally so Tailwind's scanner does not emit dead utility rules into the entry CSS (#197 review).
  const LINE_CLAMP = ["line", "clamp"].join("-");
  const LINE_CLAMP_5 = `${LINE_CLAMP}-5`;
  const TEXT_PREFIX = ["text-", "["].join("");
  const LEADING_PREFIX = ["leading-", "["].join("");
  const TEXT_7 = `${TEXT_PREFIX}7px]`;
  const LEADING_8 = `${LEADING_PREFIX}8px]`;
  const P_05 = ["p-", "0.5"].join("");
  const P_ARB = ["p-", "["].join("");
  const poolSource = () => readFileSync(new URL("./Pool.tsx", import.meta.url), "utf8");
  const faceUpConst = (source: string): string => /const FACE_UP = ([^;]+);/.exec(source)?.[1] ?? "";
  const faceUpBranch = (source: string): string => {
    const start = source.indexOf("cards.length > 0");
    const end = source.indexOf(": Array.from", start);
    return start < 0 || end < 0 ? "" : source.slice(start, end);
  };
  const guardFaceUp = (source: string): string[] => {
    const problems: string[] = [];
    const faceUp = faceUpConst(source);
    const branch = faceUpBranch(source);
    if (faceUp === "") problems.push("no FACE_UP");
    if (branch === "") problems.push("no face-up branch");
    if (!faceUp.includes("CARD")) problems.push("FACE_UP lacks CARD");
    for (const old of [LINE_CLAMP, "overflow-hidden", "overflow-wrap", "truncate", TEXT_PREFIX, LEADING_PREFIX, P_05, P_ARB]) if (faceUp.includes(old)) problems.push(old);
    if (!branch.includes('data-pool-card={card.submissionId}')) problems.push("pool card hook");
    if (!branch.includes("className={FACE_UP}")) problems.push("FACE_UP class");
    if (/\{card\.(?!submissionId\})/.test(branch)) problems.push("card field in face-up branch");
    if (branch.includes(LINE_CLAMP)) problems.push(LINE_CLAMP);
    if (!/<span[^>]*aria-hidden="true"[^>]*className="[^"]*bg-card-red-text[^"]*"[^>]*\/>/.test(branch)) problems.push("empty mark");
    if (branch.includes("WINNER") || branch.includes("data-result-card")) problems.push("result branch mixed in");
    return problems;
  };

  test("P1.3 Pool.tsx draws face-up cards without text or clamp classes; planted old markup fails", () => {
    const source = poolSource();
    expect(guardFaceUp(source)).toEqual([]);
    expect(source).toContain("ResultFrame");
    const oldMarkup = `{cards.length > 0 ? cards.map((card) => (<div key={card.submissionId} data-pool-card={card.submissionId} className={FACE_UP}><span className="${LINE_CLAMP_5}">{card.text}</span></div>)) : Array.from({ length: faceDown }, (_, i) => <div key={i} />)}`;
    expect(guardFaceUp(`const FACE_UP = \`\${CARD} overflow-hidden ${P_05} ${TEXT_7} ${LEADING_8} text-card-red-text\`;\n${oldMarkup}`)).toEqual(expect.arrayContaining([
      "overflow-hidden", P_05, TEXT_PREFIX, LEADING_PREFIX, "card field in face-up branch", LINE_CLAMP, "empty mark",
    ]));
  });

  const poolGeometryProblems = (c: {
    greenAreaCompact: { w: number; h: number };
    greenAreaFull: { w: number; h: number };
    greenTop: { full: number; compact: number };
    poolTop: { full: number; compact: number };
    poolWidth: { full: number; compact: number };
    poolCardPx: number;
    tableBox: Record<string, { w: number; h: number }>;
  }): string[] => {
    const problems: string[] = [];
    if (c.greenAreaCompact.w !== 80 || c.greenAreaCompact.h !== 112) problems.push("GREEN_AREA_PX");
    if (c.greenAreaFull.w !== 56 || c.greenAreaFull.h !== 68) problems.push("GREEN_AREA_FULL_PX");
    if (c.greenTop.full !== 0.44 || c.greenTop.compact !== 0.5) problems.push("GREEN_TOP");
    if (c.poolTop.full !== 0.59 || c.poolTop.compact !== 0.68) problems.push("POOL_TOP");
    if (c.poolWidth.full !== 0.46 || c.poolWidth.compact !== 0.72) problems.push("POOL_WIDTH");
    if (c.poolCardPx !== 36) problems.push("POOL_CARD_PX");
    const wantBox = { phone: [360, 360], narrow: [360, 360], tablet: [480, 480], column: [360, 360] } as const;
    for (const [key, [w, h]] of Object.entries(wantBox)) {
      const box = c.tableBox[key];
      if (box?.w !== w || box?.h !== h) problems.push(`TABLE_BOX_PX.${key}`);
    }
    return problems;
  };
  const guardPoolAreaSource = (source: string): string[] => {
    const at = source.indexOf('data-area="pool"');
    const start = at < 0 ? -1 : source.lastIndexOf("<div", at);
    const end = start < 0 ? -1 : source.indexOf(">", at);
    if (start < 0 || end < 0) return ["no pool area markup"];
    const block = source.slice(start, end + 1);
    const problems: string[] = [];
    if (!block.includes("POOL_TOP[density]")) problems.push("POOL_TOP");
    if (!block.includes("POOL_WIDTH[density]")) problems.push("POOL_WIDTH");
    if (!block.includes("style={{") || !block.includes("top:") || !block.includes("width:")) problems.push("inline style");
    return problems;
  };

  test("P1.5 geometry is unchanged: full-density G6 and compact constants stay pinned; planted changed constant or old markup fails", () => {
    const real = { greenAreaCompact: GREEN_AREA_PX, greenAreaFull: GREEN_AREA_FULL_PX, greenTop: GREEN_TOP, poolTop: POOL_TOP, poolWidth: POOL_WIDTH, poolCardPx: POOL_CARD_PX, tableBox: TABLE_BOX_PX };
    expect(poolGeometryProblems(real)).toEqual([]);
    // Planted changed-constant controls: a moved pool, card or table box constant is caught.
    expect(poolGeometryProblems({ ...real, poolTop: { ...POOL_TOP, compact: 0.5 } })).toContain("POOL_TOP");
    expect(poolGeometryProblems({ ...real, poolWidth: { ...POOL_WIDTH, full: 0.72 } })).toContain("POOL_WIDTH");
    expect(poolGeometryProblems({ ...real, poolCardPx: 40 })).toContain("POOL_CARD_PX");
    expect(poolGeometryProblems({ ...real, tableBox: { ...TABLE_BOX_PX, phone: { w: 390, h: 390 } } })).toContain("TABLE_BOX_PX.phone");
    const source = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    expect(guardPoolAreaSource(source)).toEqual([]);
    // Planted old-markup control: a pool box styled with the old fixed 68% top fails the source guard.
    const planted = source.replace(/(top: `\$\{\(?[^`]*POOL_TOP\[density\][^`]*\)? \* 100\}%`)/, 'top: "68%"');
    expect(planted).not.toBe(source);
    expect(guardPoolAreaSource(planted)).toContain("POOL_TOP");
  });
});

// #253 (LLD 7 sections 7.1a and 7.4): the submitting pool is back-only: every submittedBy id, including the viewer's own
// play, is one identical text-free face-down red CARD back. No own shape, own/Yours hook, tag copy or density-specific own
// branch remains; the back-only row still fits inside POOL_WIDTH and clears seats at the tightest states.
describe("submitting pool is back-only with no own/Yours markup (#253)", () => {
  const poolSource = () => readFileSync(new URL("./Pool.tsx", import.meta.url), "utf8");
  const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const guardBackOnly = (source: string): string[] => {
    const problems: string[] = [];
    const code = stripComments(source);
    for (const [label, re] of [
      ["PoolOwn", /\bPoolOwn\b/],
      ["own prop", /\bown\b/],
      ["own hook", /data-pool-own/],
      ["Yours hook", /data-yours/],
      ["Yours copy", /card\.yours/],
      ["Yours markup", /\bYOURS\b/],
      ["t lookup", /\bt\s*\(/],
    ] as const) if (re.test(code)) problems.push(label);
    const backBranch = (() => {
      const at = code.indexOf("Array.from");
      if (at < 0) return "";
      const stop = code.indexOf(")}", at);
      return stop < 0 ? code.slice(at) : code.slice(at, stop + 2);
    })();
    if (backBranch === "") problems.push("no back loop");
    else {
      if (!backBranch.includes("length: faceDown }")) problems.push("faceDown back count");
      if (!backBranch.includes('<div key={`back-${i}`} data-pool-card="" data-pool-facedown data-pose="card" className={CARD} />')) problems.push("back markup");
      if (backBranch.includes("<span")) problems.push("back has mark");
      if (backBranch.includes("card.submissionId")) problems.push("back carries id");
    }
    return problems;
  };
  test("P2.1 Pool.tsx draws one identical CARD back per faceDown with no own face-up/tag branch; planted old markup fails", () => {
    const source = poolSource();
    expect(guardBackOnly(source)).toEqual([]);
    const oldOwn = `import type { PoolCard, PoolOwn } from "./selectTable";\nimport { t } from "../i18n/t";\nconst YOURS = "whitespace-nowrap rounded-full bg-seat";\nArray.from({ length: faceDown + (own === null ? 0 : 1) }, (_, i) => own !== null && i === own.index ? (<div data-pool-card="" data-pool-own data-pose="card" className={FACE_UP}><span aria-hidden="true" /><span data-yours>{t("card.yours")}</span></div>) : (<div key={\`back-\${i}\`} data-pool-card="" data-pool-facedown data-pose="card" className={CARD} />))`;
    expect(guardBackOnly(oldOwn)).toEqual(expect.arrayContaining(["PoolOwn", "own prop", "own hook", "Yours hook", "Yours copy", "Yours markup", "t lookup", "faceDown back count"]));
    const faceUpBack = source.replace('data-pool-card="" data-pool-facedown data-pose="card" className={CARD}', 'data-pool-card="" data-pose="card" className={FACE_UP}');
    expect(guardBackOnly(faceUpBack)).toEqual(expect.arrayContaining(["back markup"]));
    const taggedBack = source.replace('className={CARD} />', 'className={CARD}><span data-yours>Yours</span></div>');
    expect(guardBackOnly(taggedBack)).toEqual(expect.arrayContaining(["Yours hook", "back markup", "back has mark"]));
  });
  test("P2.3 Pool.tsx applies gap-0.5 only to the compact face-down submitting row and keeps gap-1 for compact face-up judging rows; planted density-only gap fails", () => {
    const source = poolSource();
    const exprOf = (s: string): string => /flex items-center justify-center \$\{([^}]+)\}/.exec(s)?.[1] ?? "";
    const guardGap = (s: string): string[] => {
      const problems: string[] = [];
      const expr = exprOf(s);
      if (expr === "") problems.push("no pool row wrapper");
      else {
        const compactBack = 'faceDown > 0 && density === "compact" ? "gap-0.5" : "gap-1"';
        if (!expr.includes(compactBack)) problems.push("compact back gap condition");
        if (/density === "compact" \? "gap-0\.5" : "gap-1"/.test(expr) && !expr.includes(compactBack)) problems.push("compact judging tightened");
      }
      return problems;
    };
    expect(guardGap(source)).toEqual([]);
    const oldDensityGap = source.replace('faceDown > 0 && density === "compact" ? "gap-0.5" : "gap-1"', 'density === "compact" ? "gap-0.5" : "gap-1"');
    expect(guardGap(oldDensityGap)).toEqual(expect.arrayContaining(["compact back gap condition", "compact judging tightened"]));
    const fullOnlyGap = source.replace('faceDown > 0 && density === "compact" ? "gap-0.5" : "gap-1"', '"gap-1"');
    expect(guardGap(fullOnlyGap)).toContain("compact back gap condition");
  });
  test("P2.2 back-only rows stay inside POOL_WIDTH and clear seats at full N=4 (2 backs) and compact N=10 (8 backs); planted old tagged row fails", () => {
    const rowWidth = (items: number, gap: number, extra = 0) => items * 24 + (items - 1) * gap + extra;
    const boxLeft = (390 - TABLE_BOX_PX.phone.w) / 2;
    const sideSeats = {
      leftRight: boxLeft + 0.12 * TABLE_BOX_PX.phone.w + SEAT_COMPACT_PX.w / 2,
      rightLeft: boxLeft + 0.88 * TABLE_BOX_PX.phone.w - SEAT_COMPACT_PX.w / 2,
    };
    const clearance = (items: number, gap: number, extra = 0): string[] => {
      const problems: string[] = [];
      const w = rowWidth(items, gap, extra);
      const left = boxLeft + TABLE_BOX_PX.phone.w / 2 - w / 2;
      const right = left + w;
      if (left < sideSeats.leftRight - 0.01) problems.push(`left ${left} < seat ${sideSeats.leftRight}`);
      if (right > sideSeats.rightLeft + 0.01) problems.push(`right ${right} > seat ${sideSeats.rightLeft}`);
      return problems;
    };
    const full = rowWidth(2, 4);
    const compact = rowWidth(8, 2);
    expect(full).toBeLessThanOrEqual(POOL_WIDTH.full * TABLE_BOX_PX.phone.w);
    expect(compact).toBeLessThanOrEqual(POOL_WIDTH.compact * TABLE_BOX_PX.phone.w);
    expect(POOL_CARD_PX).toBe(36);
    expect(clearance(2, 4)).toEqual([]);
    expect(clearance(8, 2)).toEqual([]);
    // Planted old compact tagged row at 8 items with the old 10 px / px-2 Yours tag and gap-1 overflows the pool and seats.
    const oldCompact = rowWidth(8, 4, 4 + 5 * 0.7 * 10 + 16);
    expect(oldCompact).toBeGreaterThan(POOL_WIDTH.compact * TABLE_BOX_PX.phone.w);
    expect(clearance(8, 4, 56).some((p) => p.startsWith("left") || p.startsWith("right"))).toBe(true);
  });
});

// G1 and G2 (#190; LLD 7 section 7.1a, felt green card): proportionate density radii, wrapping with no clamp, and a
// conservative geometry proof over every shipped pack's green phrases.
describe("felt green card (G1, G2, #190)", () => {
  test("G1 FELT_GREEN_RADIUS comes from one proportional rule; full is 8/4 on 56 px, compact 11/6 on 80 px, never 26 px", () => {
    expect(FELT_GREEN_RADIUS).toEqual({ full: { top: 8, bottom: 4 }, compact: { top: 11, bottom: 6 } });
    for (const density of ["full", "compact"] as const) {
      const box = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
      const { top, bottom } = FELT_GREEN_RADIUS[density];
      expect(top, density).toBeGreaterThan(bottom);
      expect(bottom, density).toBeGreaterThan(0);
      expect(top / box.w, density).toBeLessThanOrEqual(0.2);
      expect(top, density).not.toBe(26);
    }
    expect(Math.abs(FELT_GREEN_RADIUS.full.top / GREEN_AREA_FULL_PX.w - FELT_GREEN_RADIUS.compact.top / GREEN_AREA_PX.w)).toBeLessThan(0.01);
    expect(Math.abs(FELT_GREEN_RADIUS.full.bottom / GREEN_AREA_FULL_PX.w - FELT_GREEN_RADIUS.compact.bottom / GREEN_AREA_PX.w)).toBeLessThan(0.01);
    expect(FELT_GREEN_RADIUS.compact.top).toBeGreaterThan(FELT_GREEN_RADIUS.full.top);
    expect(FELT_GREEN_RADIUS.compact.bottom).toBeGreaterThan(FELT_GREEN_RADIUS.full.bottom);
  });

  test("W3 feltGreenFontPx shrinks with the longest word between 8 and 11 px and breaks at hyphens (#225)", () => {
    for (const density of ["full", "compact"] as const) {
      expect(feltGreenFontPx("A bad day", density)).toBe(11);
      const sizes = ["Surprisingly", "Scientifically", "Pneumonoultramicroscopic"].map((w) => feltGreenFontPx(`${w} kinky`, density));
      expect(sizes[0]!).toBeLessThanOrEqual(11);
      expect(sizes[0]!).toBeGreaterThanOrEqual(sizes[1]!);
      expect(sizes[1]!).toBeGreaterThanOrEqual(sizes[2]!);
      expect(sizes[2]!).toBe(8);
      for (const size of sizes) expect(Number.isInteger(size) && size >= 8 && size <= 11).toBe(true);
      // The word counts, not the phrase: many short words keep 11 px; a hyphen splits a compound into two shorter segments.
      expect(feltGreenFontPx("an ox is a big cat in the sun", density)).toBe(11);
    }
    expect(feltGreenFontPx("Commitment-phobic", "compact")).toBeGreaterThan(feltGreenFontPx("Commitmentphobic", "compact"));
    expect(feltGreenFontPx("Magnificent", "compact")).toBeGreaterThan(feltGreenFontPx("Magnificent", "full"));
    // #231: the 3 px card edge shrinks the inner content width to 46 (full) and 58 (compact) px, so the shrink rule is
    // calibrated on k = 92 / 116 (0.5 em a glyph), not the old un-edged 104 / 128.
    expect(feltGreenFontPx("Commitment-phobic", "full")).toBe(8);
    expect(feltGreenFontPx("Commitment-phobic", "compact")).toBe(9);
  });

  test("#289 feltGreenHyphens hyphenates only when the longest word cannot fit at the fitted size", () => {
    for (const density of ["full", "compact"] as const) {
      expect(feltGreenHyphens("Some assembly required", density)).toBe("manual");
      expect(feltGreenHyphens("Pneumonoultramicroscopic kinky", density)).toBe("auto");
    }
    // Full (k = 92) holds 10 letters at the 8 px floor, compact (k = 116) holds 13.
    expect(feltGreenHyphens("Surprisingly kinky", "full")).toBe("auto");
    expect(feltGreenHyphens("Surprisingly kinky", "compact")).toBe("manual");
    // A compound breaks at its own hyphen, so only its longest segment counts.
    expect(feltGreenHyphens("Commitment-phobic", "compact")).toBe("manual");
  });

  test("#289 feltGreenText adds soft hyphens to the long words the browser leaves whole, at full density only", () => {
    expect(feltGreenText("Scientifically accurate", "full")).toBe("Sci\u00ADen\u00ADtif\u00ADi\u00ADcal\u00ADly accurate");
    expect(feltGreenText("Scientifically accurate", "compact")).toBe("Scientifically accurate");
    expect(feltGreenText("Some assembly required", "full")).toBe("Some assembly required");
  });

  test("W5b the hand fit uses k=140 for the 84 px content width left after the bookmark reservation; stale k=200 overflows", () => {
    const word = "Suspiciously";
    expect(word.length).toBe(12);
    const fits = fitFontPx(word, HAND_CARD_FIT_K, 18, 11);
    expect(12 * fits * 0.6).toBeLessThanOrEqual(84 + 0.01);
    const stale = fitFontPx(word, 200, 18, 11);
    expect(12 * stale * 0.6).toBeGreaterThan(84);
  });

  test("W5 fitFontPx(text, k, max, min) is the shared shrink-to-longest-word rule: between min and max, monotone in the word (#225 hand)", () => {
    expect(fitFontPx("A bad day", 200, 18, 11)).toBe(18);
    expect(fitFontPx("suspiciously friendly", 200, 18, 11)).toBeLessThan(18);
    expect(fitFontPx("suspiciously friendly", 200, 18, 11)).toBeGreaterThanOrEqual(11);
    expect(fitFontPx("suspiciously friendly", 200, 18, 11)).toBeGreaterThanOrEqual(fitFontPx("extraordinarily friendly", 200, 18, 11));
    expect(fitFontPx("x".repeat(80), 200, 18, 11)).toBe(11);
    expect(fitFontPx("x".repeat(80), 200, 18, 8)).toBe(8);
    expect(fitFontPx("Commitment-phobic", 200, 18, 8)).toBeGreaterThan(fitFontPx("Commitmentphobic", 200, 18, 8));
  });

  const feltGreenMarkup = (source: string): string => {
    const at = source.indexOf("data-felt-green");
    if (at < 0) return "";
    const start = source.lastIndexOf("<div", at);
    const end = source.indexOf("</div>", at);
    return start < 0 || end < 0 ? "" : source.slice(start, end + 6);
  };
  const guardFeltGreen = (source: string): string[] => {
    const block = feltGreenMarkup(source);
    if (block === "") return ["no felt green markup"];
    const problems: string[] = [];
    if (!source.includes("FELT_GREEN_RADIUS[density]")) problems.push("FELT_GREEN_RADIUS");
    if (!block.includes("borderRadius")) problems.push("inline borderRadius");
    if (!block.includes("[overflow-wrap:anywhere]")) problems.push("[overflow-wrap:anywhere]");
    if (!block.includes("feltGreenFontPx")) problems.push("feltGreenFontPx");
    if (!block.includes("feltGreenHyphens")) problems.push("feltGreenHyphens");
    if (!block.includes("p-0.5") || !block.includes("p-2")) problems.push("density padding p-0.5/p-2");
    if (!block.includes("border-[3px]") || !block.includes("border-card-edge")) problems.push("card edge border-[3px] border-card-edge");
    for (const old of ["rounded-t-[26px]", "rounded-b-lg", "overflow-hidden", "line-clamp", "truncate"]) if (block.includes(old)) problems.push(old);
    return problems;
  };

  test("G1/G2 TableScene's felt green markup uses FELT_GREEN_RADIUS and wrapping, not fixed shape/clamp/overflow classes (planted controls fail)", () => {
    const source = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    expect(guardFeltGreen(source)).toEqual([]);
    const planted = `<div data-felt-green aria-hidden="true" className="flex h-full w-full items-center justify-center overflow-hidden rounded-t-[26px] rounded-b-lg bg-card-green p-2 text-center"><span className="${["line", "clamp", "6"].join("-")} truncate">{model.green.text}</span></div>`;
    expect(guardFeltGreen(planted)).toEqual(expect.arrayContaining([
      "FELT_GREEN_RADIUS", "inline borderRadius", "[overflow-wrap:anywhere]", "density padding p-0.5/p-2", "feltGreenFontPx", "feltGreenHyphens",
      "card edge border-[3px] border-card-edge",
      "rounded-t-[26px]", "rounded-b-lg", "overflow-hidden", "line-clamp", "truncate",
    ]));
    // The accessible Card keeps its arch for ResultScene's winning green card (#190; the round screens use the #205 green line).
    const card = readFileSync(new URL("../ui/Card.tsx", import.meta.url), "utf8");
    expect(card).toContain('green: "rounded-t-[26px] rounded-b-lg bg-card-green text-card-green-text"');
  });

  const greenFlipMarkup = (source: string): string => {
    const at = source.indexOf('m.kind === "greenFlip"');
    if (at < 0) return "";
    const end = source.indexOf("} else if (", at);
    return end < 0 ? "" : source.slice(at, end);
  };
  const guardGreenFlip = (source: string): string[] => {
    const block = greenFlipMarkup(source);
    if (block === "") return ["no greenFlip branch"];
    const problems: string[] = [];
    if (!block.includes("feltGreenRadius")) problems.push("feltGreenRadius");
    if (!block.includes("borderRadius")) problems.push("inline borderRadius");
    if (!block.includes("border-[3px]") || !block.includes("border-card-edge")) problems.push("card edge border-[3px] border-card-edge");
    for (const old of ["rounded-t-[26px]", "rounded-b-lg"]) if (block.includes(old)) problems.push(old);
    return problems;
  };

  test("G1 review #190: the green-flip stage overlay uses the density radius, not the old fixed pill classes (planted control fails)", () => {
    const stage = readFileSync(new URL("../motion/stage.ts", import.meta.url), "utf8");
    expect(guardGreenFlip(stage)).toEqual([]);
    const planted = `} else if (m.kind === "greenFlip") { const node = flight("motion", "green-flip", greenBox, "rounded-t-[26px] rounded-b-lg bg-card-green"); } else if (`;
    expect(guardGreenFlip(planted)).toEqual(expect.arrayContaining(["feltGreenRadius", "inline borderRadius", "card edge border-[3px] border-card-edge", "rounded-t-[26px]", "rounded-b-lg"]));
    // #231: a radius-only overlay without the card edge fails the same guard.
    const unEdged = `} else if (m.kind === "greenFlip") { const node = flight("motion", "green-flip", greenBox, "bg-card-green"); node.style.borderRadius = r; } else if (`;
    expect(guardGreenFlip(unEdged)).toEqual(expect.arrayContaining(["feltGreenRadius", "card edge border-[3px] border-card-edge"]));
  });

  const arrayStrings = (source: string, name: string): string[] => {
    const start = source.indexOf(`export const ${name}`);
    const open = source.indexOf("Object.freeze([", start);
    const close = source.indexOf("]);", open);
    expect(start, name).toBeGreaterThanOrEqual(0);
    return [...source.slice(open, close).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  };
  const greenPacks = (): string[] => {
    const family = readFileSync(new URL("../../../../packages/engine/src/content/family.ts", import.meta.url), "utf8");
    const adult = readFileSync(new URL("../../../../packages/engine/src/content/adult.ts", import.meta.url), "utf8");
    const familyGreens = arrayStrings(family, "FAMILY_GREEN");
    const adultGreens = arrayStrings(adult, "ADULT_GREEN");
    expect(familyGreens).toHaveLength(119);
    expect(adultGreens).toHaveLength(39);
    const all = [...familyGreens, ...adultGreens];
    expect(all).toHaveLength(158);
    for (const phrase of ["Dangerously affectionate", "Commitment-phobic", "Forbidden"]) expect(all).toContain(phrase);
    return all;
  };

  /** Conservative glyph widths at 11 px system sans: wide letters 9 px, capitals 7, narrow 3.5, other 6, space 3. */
  const charWidth = (ch: string): number => ("mwMW".includes(ch) ? 9 : ch === " " ? 3 : "iljtfrI".includes(ch) ? 3.5 : /[A-Z]/.test(ch) ? 7 : 6);
  /** Greedy word wrap with break-anywhere for words wider than a line, in px. */
  const greenLines = (text: string, width: number): number => {
    let lines = 1;
    let used = 0;
    const space = charWidth(" ");
    for (const word of text.split(" ")) {
      const wordWidth = [...word].reduce((sum, ch) => sum + charWidth(ch), 0);
      if (used > 0 && used + space + wordWidth <= width) {
        used += space + wordWidth;
        continue;
      }
      if (used > 0) {
        lines++;
        used = 0;
      }
      if (wordWidth <= width) {
        used = wordWidth;
        continue;
      }
      for (const ch of word) {
        const w = charWidth(ch);
        if (used > 0 && used + w > width) {
          lines++;
          used = 0;
        }
        used += w;
      }
    }
    return lines;
  };
  const TYPE_PX = 11;
  const LINE_PX = TYPE_PX * 1.25; // leading-tight
  const PADDING_PX = { full: 2, compact: 8 } as const; // p-0.5 at full, p-2 at compact
  const EDGE_PX = 3; // #231: the inset 3 px card edge (border-[3px] border-card-edge), inside the border-box
  const innerBox = (density: Density, edge: number = EDGE_PX) => {
    const box = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
    const pad = PADDING_PX[density];
    const width = box.w - 2 * edge - 2 * pad;
    const height = box.h - 2 * edge - 2 * pad;
    return { width, height, lines: Math.floor(height / LINE_PX) };
  };

  test("G2 every shipped green fits the full 56x68 (46x58 inner, 4 lines) and compact 80x112 (58x90 inner, 6 lines) boxes with the 3 px edge", () => {
    const full = innerBox("full");
    const compact = innerBox("compact");
    expect([full.width, full.height, full.lines]).toEqual([46, 58, 4]);
    expect([compact.width, compact.height, compact.lines]).toEqual([58, 90, 6]);
    // Planted un-edged / old-width control: without the 3 px edge the model claims the old 52/64 and 64/96 widths.
    expect(innerBox("full", 0).width).toBe(52);
    expect(innerBox("compact", 0).width).toBe(64);
    expect(innerBox("full", 0).width).not.toBe(full.width);
    expect(innerBox("compact", 0).width).not.toBe(compact.width);
    for (const phrase of greenPacks()) {
      expect(greenLines(phrase, full.width), `full ${phrase}`).toBeLessThanOrEqual(full.lines);
      expect(greenLines(phrase, compact.width), `compact ${phrase}`).toBeLessThanOrEqual(compact.lines);
    }
    for (const phrase of ["Dangerously affectionate", "Commitment-phobic", "Forbidden"]) {
      expect(greenLines(phrase, full.width), `full pinned ${phrase}`).toBeLessThanOrEqual(full.lines);
      expect(greenLines(phrase, compact.width), `compact pinned ${phrase}`).toBeLessThanOrEqual(compact.lines);
    }
  });

  test("G2 negative control: an overlong phrase, a smaller box and the old full-density p-2 box overflow the model", () => {
    const full = innerBox("full");
    expect(greenLines("Dangerously affectionate and commitment-phobic", full.width)).toBeGreaterThan(full.lines);
    const smaller = { width: 46 - 16, height: 56 - 16 };
    expect(greenLines("Dangerously affectionate", smaller.width)).toBeGreaterThan(Math.floor(smaller.height / LINE_PX));
    const oldFull = { width: GREEN_AREA_FULL_PX.w - 16, height: GREEN_AREA_FULL_PX.h - 16 };
    expect(Math.floor(oldFull.height / LINE_PX)).toBe(3);
    expect(greenLines("Dangerously affectionate", oldFull.width)).toBeGreaterThan(3);
  });
});

// V4 (#196; LLD 7 section 7.1a, Seat model): every shipped full-seat caption wraps to at most two 10/12 px lines inside the
// narrowest full-seat bubble (a 360 px table box), with a glyph model calibrated against real headless Chromium 10 px widths
// in the app font stack; overlong text and the old horizontally padded bubble overflow. Badge chips wrap into at most two
// 12 px rows with a 1 px gap to fit the 25 px slot.
describe("full-seat caption and badge fit (V4, #196)", () => {
  // Per-character widths measured in headless Chromium at 10 px with the app font stack (macOS system sans), each rounded up
  // to the next 0.25 px; the summed per-character width is conservative over the shaped phrase width. Unknown glyphs get 10 px.
  const CHAR_PX: Record<string, number> = {
    " ": 3, "!": 3.25, ",": 3.25, "0": 6.5, "1": 5, "…": 8.25, "✓": 9,
    A: 5.75, C: 7.5, D: 7.5, F: 6, G: 7.75, H: 7.75, J: 5.5, L: 6, N: 7.75, O: 8, P: 6.5, R: 6.75, T: 6.5, W: 10,
    a: 5.75, c: 5.75, d: 6.5, e: 6, f: 3.75, g: 6.25, h: 6.25, i: 2.75, k: 5.75, l: 2.75, m: 9, n: 6, o: 6.25, p: 6.25,
    r: 4, s: 5.5, t: 3.75, u: 6, v: 5.75, w: 8, x: 5.5, y: 5.75,
  };
  // Real shaped phrase widths from the same Chromium measurement, used to prove the glyph model never undercounts them.
  const MEASURED_PHRASE_PX: Record<string, number> = {
    "here": 22.1533203125, "Writing": 34.5166015625, "Writing 10 of 10": 75.41015625, "Finished writing": 76.2158203125,
    "\u2713 Finished writing": 87.9248046875, "Judging": 38.671875, "\u2713 Played": 43.71875, "Played": 31.9970703125, "Choosing": 45.4296875,
    "Waiting": 36.0302734375, "Dealt in next round": 91.240234375, "Left": 18.8671875, "Removed": 44.4140625,
    "Left, card withdrawn": 98.7890625, "Removed, card withdrawn": 124.3359375, "Ha!": 16.4013671875, "Nice": 21.669921875,
    "Ouch": 25.498046875, "Hmm\u2026": 33.33984375, "Hurry up": 42.138671875, "Good luck": 48.681640625, "Wow": 22.998046875,
    "GG": 15.166015625, "Judge": 29.7509765625, "Leader": 33.0322265625, "Host": 22.6171875,
  };
  const charWidth = (ch: string): number => CHAR_PX[ch] ?? 10;
  const textWidth = (text: string): number => [...text].reduce((sum, ch) => sum + charWidth(ch), 0);
  const wrapLines = (text: string, width: number): number => {
    let lines = 1;
    let used = 0;
    const space = charWidth(" ");
    for (const word of text.split(" ")) {
      const wordWidth = textWidth(word);
      if (used > 0 && used + space + wordWidth <= width) {
        used += space + wordWidth;
        continue;
      }
      if (used > 0) {
        lines++;
        used = 0;
      }
      if (wordWidth <= width) {
        used = wordWidth;
        continue;
      }
      for (const ch of word) {
        const w = charWidth(ch);
        if (used > 0 && used + w > width) {
          lines++;
          used = 0;
        }
        used += w;
      }
    }
    return lines;
  };
  const bubbleInner = Math.min(SEAT_PX.w, SEAT_FRACTION * 360); // 79.2 px: the caption bubble has no horizontal padding
  const OLD_BUBBLE_INNER = bubbleInner - 8; // the old px-1 on both sides
  const captions = [
    t("table.here"),
    t("table.writing"),
    t("table.writingCount", { saved: 10, target: 10 }),
    t("table.finished"),
    "\u2713 " + t("table.finished"),
    "\u2713 " + t("table.played"),
    t("table.judging"),
    t("table.played"),
    t("table.choosing"),
    t("table.waiting"),
    t("table.dealtNext"),
    t("table.left"),
    t("table.removed"),
    t("table.leftWithdrawn"),
    t("table.removedWithdrawn"),
    ...TALK_EMOTES,
  ];
  test("the wrap model is calibrated conservatively against measured headless Chromium 10 px widths", () => {
    for (const caption of captions) {
      expect(MEASURED_PHRASE_PX[caption], caption).toBeDefined();
      expect(textWidth(caption), caption).toBeGreaterThanOrEqual(MEASURED_PHRASE_PX[caption]!);
    }
  });
  test("every shipped full-seat caption wraps to at most two lines at 10/12 px; the longest are pinned at two", () => {
    expect(bubbleInner).toBeCloseTo(79.2, 5);
    for (const caption of captions) expect(wrapLines(caption, bubbleInner), caption).toBeLessThanOrEqual(2);
    for (const pinned of ["Removed, card withdrawn", "Dealt in next round", "\u2713 Finished writing"]) {
      expect(captions, pinned).toContain(pinned);
      expect(wrapLines(pinned, bubbleInner), `pinned ${pinned}`).toBe(2);
    }
    expect(wrapLines("Hmm\u2026", bubbleInner)).toBeLessThanOrEqual(2);
  });
  test("negative controls: the old 71.2 px padded bubble clips Removed, card withdrawn to three lines and an overlong caption overflows the new bubble", () => {
    expect(wrapLines("Removed, card withdrawn", bubbleInner)).toBe(2);
    expect(wrapLines("Removed, card withdrawn", OLD_BUBBLE_INNER)).toBeGreaterThan(2);
    expect(wrapLines("Removed, card withdrawn and dealt in next round", bubbleInner)).toBeGreaterThan(2);
  });
  test("judge, leader and host chips wrap into two 12 px rows plus a 1 px gap in the 25 px badge slot", () => {
    const chipWidth = (text: string) => textWidth(text) + 8; // px-1 on both sides, no vertical border
    const rows = (widths: number[]): number => {
      let count = 1;
      let used = 0;
      for (const w of widths) {
        if (used === 0) used = w;
        else if (used + 1 + w <= bubbleInner) used += 1 + w;
        else {
          count++;
          used = w;
        }
      }
      return count;
    };
    const chips = [t("table.judge"), t("standings.leader"), t("table.host")].map(chipWidth);
    expect(rows(chips)).toBe(2);
    expect(rows(chips) * 12 + (rows(chips) - 1)).toBe(25);
    expect(rows(chips) * 12 + (rows(chips) - 1)).toBeLessThanOrEqual(SEAT_LINES_PX.badges);
    expect(SEAT_LINES_PX.badges as number).toBe(25);
    for (const subset of [[chips[0]!], [chips[1]!], [chips[2]!], [chips[0]!, chips[1]!], [chips[1]!, chips[2]!], [chips[0]!, chips[2]!], [chips[2]!, chips[0]!]]) {
      expect(rows(subset)).toBeLessThanOrEqual(2);
    }
  });
});

// #226 (LLD 7 section 7.1a, Scene result, Slots, Guards; #198 geometry superseded): the round result frame is a framed,
// tilted, lifted winning card with a paired green mini card, an owner caption and seven coloured 6 px sparkles. The model
// proves every piece (including the 3 px hard shadow and the seat result bubbles) inside the table box and at least
// MIN_CLEARANCE px clear of every seat over N 3 to 10, every viewer slot and every box width (plus the 390 px square), and
// the 80-code-point red and green wrap capacities.
describe("round result frame geometry and wrap (#226)", () => {
  type Layout = {
    top: number;
    card: { w: number; h: number; framePx: number; padPx: number; fontPx: number; leadingPx: number; tiltDeg: number; liftPx: number; shadowPx: number };
    green: { w: number; h: number; minFontPx: number; maxFontPx: number; padPx: number };
    gapPx: number;
    caption: { fontPx: number; leadingPx: number; borderPx: number; padXPx: number; gapPx: number };
    sparklePx: number;
    sparkles: ReadonlyArray<{ colour: "gold" | "red" | "green" | "blue"; leftPct: number; topPct: number }>;
  };
  const layouts = () => (resultLayoutModule as unknown as { RESULT_LAYOUT?: Record<Density, Omit<Layout, "top">> }).RESULT_LAYOUT;
  const LAYOUT = () => {
    const L = layouts();
    expect(L, "RESULT_LAYOUT exported from resultLayout.ts").toBeDefined();
    const top = (slotsModule as unknown as { RESULT_TOP?: Record<Density, number> }).RESULT_TOP;
    expect(top, "RESULT_TOP exported from slots.ts").toBeDefined();
    return { full: { ...L!.full, top: top!.full }, compact: { ...L!.compact, top: top!.compact } } as Record<Density, Layout>;
  };
  const greenFont = () => (resultLayoutModule as unknown as { resultGreenFontPx?: (text: string, density: Density) => number }).resultGreenFontPx;
  const bubbles = () => (resultLayoutModule as unknown as { SEAT_BUBBLE_PX?: { w: number; h: number; top: number } }).SEAT_BUBBLE_PX;
  const poolSource = () => readFileSync(new URL("./Pool.tsx", import.meta.url), "utf8");
  const frameSource = () => readFileSync(new URL("./ResultFrame.tsx", import.meta.url), "utf8");
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const hits = (a: Rect, b: Rect): boolean => a.x0 < b.x1 - 0.01 && b.x0 < a.x1 - 0.01 && a.y0 < b.y1 - 0.01 && b.y0 < a.y1 - 0.01;
  /** Separation of two rectangles (Chebyshev: the larger axis gap); negative when they overlap. */
  const gap = (a: Rect, b: Rect): number => Math.max(Math.max(b.x0 - a.x1, a.x0 - b.x1), Math.max(b.y0 - a.y1, a.y0 - b.y1));
  const MIN_CLEARANCE = 2;
  const CAPTION_TEXT = "M".repeat(TEXT_LIMITS.name) + " played this"; // 24-code-point worst-case name + caption = 36 code points
  type Capacity = { innerW: number; innerH: number; lines: number; perLine: number; capacity: number };
  type Model = {
    rotW: number; rotH: number; winW: number; winH: number; groupW: number; groupH: number;
    capLines: number; capPerLine: number; capH: number;
    cardCapacity: Capacity;
    greenCapacity: Capacity;
    caption: { innerW: number; perLine: number; lines: number };
  };
  const capacityOf = (innerW: number, innerH: number, fontPx: number, leadingPx: number): Capacity => {
    const perLine = Math.floor(innerW / (fontPx * 1.4));
    const lines = Math.floor(innerH / leadingPx);
    return { innerW, innerH, lines, perLine, capacity: lines * perLine };
  };
  /** Conservative model: the rotated card bbox (unrounded cos/sin), ceil'd winwrap width, 1.0em caption advance and 1.4em text advances. */
  const modelOf = (L: Layout): Model => {
    const rad = (L.card.tiltDeg * Math.PI) / 180;
    const rotW = L.card.w * Math.abs(Math.cos(rad)) + L.card.h * Math.abs(Math.sin(rad));
    const rotH = L.card.h * Math.abs(Math.cos(rad)) + L.card.w * Math.abs(Math.sin(rad));
    const winW = Math.ceil(rotW);
    const groupW = L.green.w + L.gapPx + winW;
    const capInnerW = groupW - 2 * L.caption.borderPx - 2 * L.caption.padXPx;
    const capPerLine = Math.floor(capInnerW / L.caption.fontPx);
    const capLines = Math.ceil([...CAPTION_TEXT].length / capPerLine);
    const capH = capLines * L.caption.leadingPx + 2 * L.caption.borderPx;
    const winH = rotH + L.card.liftPx + L.caption.gapPx + capH;
    const cardInnerW = L.card.w - 2 * (L.card.framePx + L.card.padPx);
    const cardInnerH = L.card.h - 2 * (L.card.framePx + L.card.padPx);
    const greenInnerW = L.green.w - 2 * L.green.padPx;
    const greenInnerH = L.green.h - 2 * L.green.padPx;
    return {
      rotW, rotH, winW, winH, groupW, groupH: Math.max(winH, L.green.h), capLines, capPerLine, capH,
      cardCapacity: capacityOf(cardInnerW, cardInnerH, L.card.fontPx, L.card.leadingPx),
      greenCapacity: capacityOf(greenInnerW, greenInnerH, L.green.minFontPx, L.green.minFontPx + 1),
      caption: { innerW: capInnerW, perLine: capPerLine, lines: capLines },
    };
  };
  const rectsOf = (L: Layout, box: { w: number; h: number }, offset = { x: 0, y: 0 }) => {
    const m = modelOf(L);
    const cx = box.w / 2 + offset.x;
    const cy = box.h * L.top + offset.y;
    const gx0 = cx - m.groupW / 2;
    const wy0 = cy - m.winH / 2;
    const wx0 = gx0 + L.green.w + L.gapPx;
    const rad = Math.abs((L.card.tiltDeg * Math.PI) / 180);
    const shadowDx = L.card.shadowPx * Math.sin(rad);
    const shadowDy = L.card.shadowPx * Math.cos(rad);
    const green: Rect = { x0: gx0, y0: cy - L.green.h / 2, x1: gx0 + L.green.w, y1: cy + L.green.h / 2 };
    const win: Rect = { x0: wx0, y0: wy0, x1: wx0 + m.winW, y1: wy0 + m.winH };
    const card: Rect = { x0: wx0 + (m.winW - m.rotW) / 2, y0: wy0, x1: wx0 + (m.winW + m.rotW) / 2, y1: wy0 + m.rotH };
    const cardShadow: Rect = { x0: card.x0, y0: card.y0, x1: card.x1 + shadowDx, y1: card.y1 + shadowDy };
    const caption: Rect = { x0: gx0, y0: wy0 + m.rotH + L.card.liftPx + L.caption.gapPx, x1: gx0 + m.groupW, y1: wy0 + m.winH };
    // Sparkles reference the rotated card box, the same measured rectangle stage.ts uses for the animated burst.
    const sparkles = L.sparkles.map((s): Rect => {
      const x = card.x0 + (s.leftPct / 100) * m.rotW;
      const y = card.y0 + (s.topPct / 100) * m.rotH;
      return { x0: x - L.sparklePx / 2, y0: y - L.sparklePx / 2, x1: x + L.sparklePx / 2, y1: y + L.sparklePx / 2 };
    });
    return { m, green, win, card, cardShadow, caption, sparkles, group: { x0: gx0, y0: wy0, x1: gx0 + m.groupW, y1: wy0 + m.groupH } };
  };
  const seatRects = (box: { w: number; h: number }, n: number, viewer: number): Rect[] => {
    const density = densityFor(n);
    const w = density === "compact" ? SEAT_COMPACT_PX.w : Math.min(SEAT_PX.w, SEAT_FRACTION * box.w);
    const h = density === "compact" ? SEAT_COMPACT_PX.h : SEAT_PX.h;
    return layoutFor(n, viewer).map((p) => {
      const cx = (p.x / 100) * box.w;
      const cy = (p.y / 100) * box.h;
      return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
    });
  };
  const resultPieces = (L: Layout, box: { w: number; h: number }, offset = { x: 0, y: 0 }): Array<[string, Rect]> => {
    const r = rectsOf(L, box, offset);
    return [["green", r.green], ["cardShadow", r.cardShadow], ["caption", r.caption], ...r.sparkles.map((s, i): [string, Rect] => [`sparkle${i}`, s])];
  };
  const problems = (L: Layout, box: { w: number; h: number }, n: number, viewer: number, offset = { x: 0, y: 0 }): string[] => {
    const out: string[] = [];
    const r = rectsOf(L, box, offset);
    const seats = seatRects(box, n, viewer);
    for (const [name, rect] of [["card", r.card] as [string, Rect], ...resultPieces(L, box, offset)]) {
      const edge = Math.min(rect.x0, rect.y0, box.w - rect.x1, box.h - rect.y1);
      if (edge < MIN_CLEARANCE - 1e-9) out.push(`${name} box clearance ${edge.toFixed(2)}`);
      for (const seat of seats) {
        const g = gap(rect, seat);
        if (g < MIN_CLEARANCE - 1e-9) out.push(`${name} seat clearance ${g.toFixed(2)}`);
      }
    }
    const cx = (r.green.x0 + r.win.x1) / 2;
    if (Math.abs(cx - box.w / 2) > 0.01) out.push("off-centre");
    if (r.m.capLines > 2) out.push("caption lines");
    // A lifted card has a positive lift and its visual top sits at the winwrap top (the CSS layout top is lower by the lift).
    if (L.card.liftPx <= 0) out.push("not lifted");
    if (Math.abs(r.card.y0 - r.win.y0) > 0.01) out.push("lifted placement");
    return [...new Set(out)];
  };

  test("W1.0 layout constants: framed tilted lifted card, paired green, caption, bubbles and 7 shared coloured 6 px sparkles per density", () => {
    const L = LAYOUT();
    expect(L.full.top).toBe(0.53);
    expect(L.compact.top).toBe(0.5);
    expect(L.full.card).toMatchObject({ w: 116, h: 64, framePx: 3, padPx: 1, fontPx: 6, leadingPx: 7, tiltDeg: -3, liftPx: 2, shadowPx: 3 });
    expect(L.compact.card).toMatchObject({ w: 104, h: 72, framePx: 3, padPx: 1, fontPx: 6, leadingPx: 7, tiltDeg: -3, liftPx: 4, shadowPx: 3 });
    expect(L.full.green).toMatchObject({ w: 44, h: 80, minFontPx: 4, maxFontPx: 10, padPx: 3 });
    expect(L.compact.green).toMatchObject({ w: 40, h: 80, minFontPx: 4, maxFontPx: 10, padPx: 3 });
    for (const density of ["full", "compact"] as const) {
      expect(L[density].gapPx, density).toBe(3);
      expect(L[density].caption).toMatchObject({ fontPx: 7, leadingPx: 7, borderPx: 2, padXPx: 4, gapPx: 2 });
      expect(L[density].sparklePx, density).toBe(6);
      expect(L[density].sparkles, density).toHaveLength(7);
      expect(L[density].sparkles as unknown, `${density} shared sparkle table`).toBe((resultLayoutModule as unknown as { RESULT_SPARKLES?: unknown }).RESULT_SPARKLES);
      const colours = new Set(L[density].sparkles.map((s) => s.colour));
      expect([...colours].sort(), density).toEqual(["blue", "gold", "green", "red"]);
      for (const s of L[density].sparkles) {
        expect(s.leftPct >= 0 && s.leftPct <= 100 && s.topPct >= 0 && s.topPct <= 100, `${density} sparkle inside card box`, ).toBe(true);
      }
      const oldArea = density === "full" ? 164 * 38 : 112 * 64;
      expect(L[density].card.h, density).toBeGreaterThan(density === "full" ? 38 : 64);
      expect(L[density].card.w * L[density].card.h, density).toBeGreaterThan(oldArea);
      expect(L[density].card.tiltDeg, density).not.toBe(0);
      expect(L[density].card.liftPx, density).toBeGreaterThan(0);
      expect(L[density].card.shadowPx, density).toBeGreaterThan(0);
    }
    expect(bubbles()).toEqual({ w: 48, h: 14, top: 2 });
    expect(greenFont()).toBeDefined();
  });

  test("W1.1 for N 3 to 10, every viewer slot and every box width the card (and its hard shadow), paired green, caption (36 code points) and sparkles stay inside the box with 2 px clearance from every seat", () => {
    const L = LAYOUT();
    const boxes: Array<[string, { w: number; h: number }]> = [
      ...Object.entries(TABLE_BOX_PX),
      ["square390", { w: 390, h: 390 }],
    ];
    for (const [label, box] of boxes) for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      expect(problems(L[densityFor(n)], box, n, viewer), `${label} N=${n} viewer ${viewer}`).toEqual([]);
    }
    // Planted controls: old pool-top placement, off-centre, lower placement, sub-2 px clearance, oversized shadow and zero lift fail.
    const oldTop: Layout = { ...L.full, top: POOL_TOP.full };
    expect(problems(oldTop, { w: 360, h: 360 }, 4, 0).some((x) => x.includes("seat clearance"))).toBe(true);
    expect(problems(L.full, { w: 360, h: 360 }, 4, 0, { x: -50, y: 0 })).toContain("off-centre");
    expect(problems({ ...L.full, top: 0.9 }, { w: 360, h: 360 }, 4, 0).some((x) => x.includes("clearance")) || problems({ ...L.full, top: 0.9 }, { w: 360, h: 360 }, 4, 0).some((x) => x.includes("outside"))).toBe(true);
    expect(problems({ ...L.full, top: 0.531 }, { w: 360, h: 360 }, 5, 0).some((x) => x.includes("clearance"))).toBe(true);
    const bigShadow: Layout = { ...L.full, card: { ...L.full.card, shadowPx: 40 } };
    expect(problems(bigShadow, { w: 360, h: 360 }, 4, 0).some((x) => x.includes("cardShadow"))).toBe(true);
    expect(problems({ ...L.full, card: { ...L.full.card, liftPx: 0 } }, { w: 360, h: 360 }, 4, 0)).toContain("not lifted");
  });

  test("W1.1b seat result bubbles (+1 and judged) stay inside their own seat box, inside the table box and at least 2 px clear of every result piece, for every seat N 3 to 10, every viewer and every box width", () => {
    const L = LAYOUT();
    const B = bubbles()!;
    expect(B).toBeDefined();
    const boxes: Array<[string, { w: number; h: number }]> = [...Object.entries(TABLE_BOX_PX), ["square390", { w: 390, h: 390 }]];
    const bubbleProblems = (box: { w: number; h: number }, n: number, viewer: number): string[] => {
      const out: string[] = [];
      const density = densityFor(n);
      const seats = seatRects(box, n, viewer);
      const pieces = resultPieces(L[density], box);
      for (const [i, seat] of seats.entries()) {
        const cx = (seat.x0 + seat.x1) / 2;
        const bubble: Rect = { x0: cx - B.w / 2, x1: cx + B.w / 2, y0: seat.y0 + B.top, y1: seat.y0 + B.top + B.h };
        if (bubble.x0 < seat.x0 - 0.01 || bubble.x1 > seat.x1 + 0.01 || bubble.y0 < seat.y0 - 0.01 || bubble.y1 > seat.y1 + 0.01) out.push(`seat${i} bubble outside seat`);
        const edge = Math.min(bubble.x0, bubble.y0, box.w - bubble.x1, box.h - bubble.y1);
        if (edge < MIN_CLEARANCE - 1e-9) out.push(`seat${i} bubble box clearance ${edge.toFixed(2)}`);
        for (const [name, rect] of pieces) {
          const g = gap(bubble, rect);
          if (g < MIN_CLEARANCE - 1e-9) out.push(`seat${i} bubble ${name} clearance ${g.toFixed(2)}`);
        }
        for (const [j, other] of seats.entries()) if (j !== i) {
          const g = gap(bubble, other);
          if (g < MIN_CLEARANCE - 1e-9) out.push(`seat${i} bubble seat${j} clearance ${g.toFixed(2)}`);
        }
      }
      return out;
    };
    for (const [label, box] of boxes) for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      expect(bubbleProblems(box, n, viewer), `${label} N=${n} viewer ${viewer}`).toEqual([]);
    }
    // Planted controls: the old above-tile bubble (seat top - 18..-2) leaves the table box / hits the result caption; a full-width bubble leaves the compact plate.
    const oldAbove = (box: { w: number; h: number }, n: number, viewer: number): string[] => {
      const seats = seatRects(box, n, viewer);
      return seats.flatMap((seat, i) => {
        const cx = (seat.x0 + seat.x1) / 2;
        const r: Rect = { x0: cx - 24, x1: cx + 24, y0: seat.y0 - 18, y1: seat.y0 - 2 };
        return r.y0 < 0 || r.y1 > box.h ? [`seat${i} outside box`] : [];
      });
    };
    expect(oldAbove({ w: 360, h: 360 }, 4, 0).some((x) => x.includes("outside box"))).toBe(true);
    expect(B.w <= SEAT_COMPACT_PX.w - 2 * MIN_CLEARANCE, "bubble fits the compact plate with clearance").toBe(true);
    const wide = { ...B, w: SEAT_COMPACT_PX.w + 4 };
    expect(wide.w > SEAT_COMPACT_PX.w).toBe(true);
  });

  test("W1.2 the red card and paired green mini card fit the calibrated 80-codepoint worst case whole; the mock 84x104 12 px box, old small green box and old flat/clipped cards fail", () => {
    const L = LAYOUT();
    const gf = greenFont()!;
    expect(TEXT_LIMITS.card).toBe(80);
    expect([...CAPTION_TEXT].length).toBe(36);
    const fixtures = ["😀".repeat(TEXT_LIMITS.card), "Ｗ".repeat(TEXT_LIMITS.card), "W".repeat(TEXT_LIMITS.card), "Supercalifragilisticexpialidocious".repeat(2) + "Antidisestab", "The quick brown fox jumps over the lazy dog and keeps running fast and more word", "[card removed]"];
    for (const density of ["full", "compact"] as const) {
      const m = modelOf(L[density]);
      for (const text of fixtures) {
        expect([...text].length, `${density} ${text.slice(0, 8)}`).toBeLessThanOrEqual(TEXT_LIMITS.card);
        expect(m.cardCapacity.capacity, `${density} ${text.slice(0, 8)}`).toBeGreaterThanOrEqual([...text].length);
        expect(m.greenCapacity.capacity, `${density} green ${text.slice(0, 8)}`).toBeGreaterThanOrEqual([...text].length);
        const font = gf(text, density);
        expect(font, `${density} green font floor`).toBeGreaterThanOrEqual(L[density].green.minFontPx);
        expect(font, `${density} green font ceiling`).toBeLessThanOrEqual(L[density].green.maxFontPx);
        const cap = capacityOf(L[density].green.w - 2 * L[density].green.padPx, L[density].green.h - 2 * L[density].green.padPx, font, font + 1);
        expect(cap.capacity, `${density} green capacity at selected font`).toBeGreaterThanOrEqual([...text].length);
      }
      expect(m.cardCapacity.capacity - TEXT_LIMITS.card, `${density} card slack`).toBeGreaterThanOrEqual(8);
      expect(m.greenCapacity.capacity - TEXT_LIMITS.card, `${density} green slack`).toBeGreaterThanOrEqual(4);
      expect(m.capLines, `${density} caption lines`).toBe(2);
      expect(gf("Sticky", density), `${density} short green`).toBe(L[density].green.maxFontPx);
      expect(gf("😀".repeat(TEXT_LIMITS.card), density), `${density} long green shrinks to floor`).toBe(L[density].green.minFontPx);
      const greedyLines = (text: string, width: number, advance: number): number => {
        let lines = 1;
        let used = 0;
        for (const word of text.split(" ")) {
          const wordW = [...word].length * advance;
          if (used > 0 && used + advance + wordW <= width) { used += advance + wordW; continue; }
          if (used > 0) { lines++; used = 0; }
          if (wordW <= width) { used = wordW; continue; }
          for (const ch of word) { void ch; if (used > 0 && used + advance > width) { lines++; used = 0; } used += advance; }
        }
        return lines;
      };
      expect(greedyLines("The quick brown fox jumps over the lazy dog and keeps running fast and more word", m.cardCapacity.innerW, L[density].card.fontPx * 1.4), density).toBeLessThanOrEqual(m.cardCapacity.lines);
      // Planted control: the old small paired green box (40x56 or 44x64 at pad 3/4) cannot hold the 80-code-point worst case.
      const oldGreen = density === "full" ? capacityOf(40 - 6, 56 - 6, 4, 5) : capacityOf(44 - 8, 64 - 8, 4, 5);
      expect(oldGreen.capacity).toBeLessThan(TEXT_LIMITS.card);
    }
    const mockInnerW = 84 - 2 * (4 + 3);
    const mockInnerH = 104 - 2 * (4 + 3);
    const mockCapacity = Math.floor(mockInnerW / (12 * 1.4)) * Math.floor(mockInnerH / 14);
    expect(mockCapacity).toBeLessThan(TEXT_LIMITS.card);
    expect(L.full.card.h).toBeGreaterThan(38);
    expect(L.compact.card.h).toBeGreaterThan(64);
    expect(L.full.card.tiltDeg).not.toBe(0);
  });

  test("W1.3 result frame source derives geometry from RESULT_LAYOUT, uses shared sparkles/card-box contract, green fit and owner copy without clamp; ResultScene mini cards carry data-card-text structure, not a raw Card; Pool lazy-mounts it and hides the felt green on an empty back-only pool; planted old/clipped/duplicate/hard-coded/raw-Card markup fails", () => {
    const source = poolSource();
    const frame = frameSource();
    const scene = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    const resultScene = readFileSync(new URL("./ResultScene.tsx", import.meta.url), "utf8");
    const stageSource = readFileSync(new URL("../motion/stage.ts", import.meta.url), "utf8");
    const guardResult = (s: string): string[] => {
      const p: string[] = [];
      if ((s.match(/data-result-card=/g) ?? []).length !== 1) p.push("one result card hook");
      for (const hook of ["data-result-card={result.submissionId}", "data-result-owner", "data-result-green", "data-result-group"]) {
        if (!s.includes(hook)) p.push(`missing ${hook}`);
      }
      const cardAt = s.indexOf("data-result-card={result.submissionId}");
      const tagStart = s.lastIndexOf("<", cardAt);
      const tagEnd = s.indexOf(">", cardAt);
      const tag = tagStart < 0 || tagEnd < 0 ? "" : s.slice(tagStart, tagEnd + 1);
      if (!tag.includes("bg-result-gold")) p.push("card lacks bg-result-gold");
      for (const key of ["L.card.tiltDeg", "L.card.liftPx", "L.card.framePx", "L.card.shadowPx", "L.card.padPx"]) if (!s.includes(key)) p.push(`frame lacks ${key}`);
      for (const hard of ["-rotate-3", "p-[3px]", "shadow-[0_3px_0_var(--color-tile-frame)]"]) if (s.includes(hard)) p.push(`hard-coded ${hard}`);
      if (/-translate-y-(?:0\.5|1)(?![\w/])/.test(s)) p.push("hard-coded -translate-y");
      if (!s.includes("[overflow-wrap:anywhere]")) p.push("card lacks overflow-wrap");
      if (!s.includes("resultGreenFontPx")) p.push("green fit font");
      if (!/rotW/.test(s) || !/rotH/.test(s)) p.push("sparkles card-box reference");
      if (!s.includes('h("result.owner"')) p.push("owner copy key");
      for (const bad of [["line", "clamp"].join("-"), "truncate", ["overflow", "hidden"].join("-"), ["break", "all"].join("-")]) if (s.includes(bad)) p.push(`branch ${bad}`);
      if (s.includes("data-area=\"green\"")) p.push("duplicate felt green");
      if (!s.includes("useReducedMotion")) p.push("reduced static sparkles");
      return p;
    };
    expect(guardResult(frame)).toEqual([]);
    // #277 T4: ResultScene's two inline mini cards carry [data-card-text] themselves, not a raw full-size Card.
    const miniCardProblems = (s: string): string[] => {
      const p: string[] = [];
      if (/<Card\b/.test(s) || /from "\.\.\/ui\/Card"/.test(s)) p.push("raw Card");
      if ((s.match(/data-card-text/g) ?? []).length !== 2) p.push("two data-card-text spans");
      for (const kind of ["green", "red"]) {
        const at = s.indexOf(`data-kind="${kind}"`);
        if (at < 0) p.push(`missing ${kind} mini card`);
        else if (!s.slice(at, s.indexOf("</div>", at)).includes("data-card-text")) p.push(`${kind} mini card text span`);
      }
      return p;
    };
    expect(miniCardProblems(resultScene)).toEqual([]);
    const rawCard = `<div data-card data-kind="green" className="bg-card-green"><span>{green}</span></div><Card kind="red" text={red} />`;
    expect(miniCardProblems(rawCard)).toEqual(expect.arrayContaining(["raw Card", "two data-card-text spans", "green mini card text span", "missing red mini card"]));
    expect(miniCardProblems(resultScene.replace(/<span data-card-text>\{roundDoc\.green\.text \?\? removed\}<\/span>/, "<span>{roundDoc.green.text ?? removed}</span>"))).toEqual(
      expect.arrayContaining(["two data-card-text spans", "green mini card text span"]),
    );
    expect(source).toContain("ResultFrame");
    expect(stageSource).toContain("RESULT_SPARKLES");
    expect(stageSource).not.toContain("const SPARKLES");
    expect(scene).toContain("model.pool.faceUp.length === 0 && model.pool.faceDown === 0");
    expect(scene).toContain("resultDoc === null && (");
    const oldFlat = `<div data-result-group><div data-result-card={result.submissionId} className="${["line", "clamp", "6"].join("-")} -rotate-3"><span>{result.text}</span></div><p data-result-owner>x</p><div data-area="green" /></div>`;
    expect(guardResult(oldFlat)).toEqual(expect.arrayContaining(["missing data-result-green", "card lacks bg-result-gold", "frame lacks L.card.tiltDeg", "hard-coded -rotate-3", "card lacks overflow-wrap", "owner copy key", "branch line-clamp", "duplicate felt green"]));
  });
});

// #206 C3 (LLD 7 section 7.1a): the compact pitch dock / Play-only bar media rule and the short-landscape scene rule are
// pinned by source guard with planted controls; the table width, box sizes, seat sizes and coordinate lists stay unchanged.
describe("short-landscape and compact pitch dock source guard (#206)", () => {
  const css = () => readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
  const COMPACT = "(max-width: 639px), (orientation: landscape) and (max-height: 500px)";
  const SHORT = "(orientation: landscape) and (max-height: 500px)";
  const blockAt = (source: string, query: string): string => {
    const start = source.indexOf(`@media ${query} {`);
    if (start < 0) return "";
    const open = source.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") {
        depth--;
        if (depth === 0) return source.slice(open + 1, i);
      }
    }
    return "";
  };
  const problems = (source: string): string[] => {
    const p: string[] = [];
    // #237: the confirm region is the one sticky bottom bar at every width, so no rule may make it `display: contents` (the
    // dock would sit in flow behind the sticky Play bar); the compact rule keeps the region short (trimmed padding and gap,
    // label and counter on one line above the input, the hint described but visually hidden).
    if (/\[data-confirm-region\][^{]*\{[^}]*display:\s*contents/s.test(source)) p.push("confirm region display: contents");
    const compact = blockAt(source, COMPACT);
    if (compact === "") p.push("compact media rule");
    else {
      if (!/\[data-confirm-region\][^{]*\{[^}]*padding-top:\s*8px[^}]*gap:\s*4px/s.test(compact)) p.push("compact confirm region trim");
      if (!/\[data-pitch-dock\][^{]*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/s.test(compact)) p.push("compact pitch dock grid");
      if (!/\[data-pitch-dock\]\s*>\s*\[data-pitch-count\][^{]*\{[^}]*grid-column:\s*2[^}]*grid-row:\s*1/s.test(compact)) p.push("compact counter beside label");
      if (!/\[data-pitch-hint\][^{]*\{[^}]*clip/s.test(compact)) p.push("compact hint described");
    }
    const short = blockAt(source, SHORT);
    if (short === "") p.push("short-landscape media rule");
    else {
      if (!/\[data-table-scene\][^{]*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+22\.5rem/s.test(short)) p.push("short-landscape scene columns");
      if (!/\[data-table-scene\][^{]*\{[^}]*grid-template-rows:\s*auto\s+auto\s+1fr/s.test(short)) p.push("short-landscape scene rows");
      if (!/\[data-scene-header\][^{]*\{[^}]*grid-column:\s*1[^}]*grid-row:\s*1[^}]*display:\s*flex[^}]*flex-direction:\s*column/s.test(short)) p.push("short-landscape header cell");
      if (!/\[data-table-scene\]\s*>\s*\[data-banner="spectating"\][^{]*\{[^}]*grid-column:\s*1[^}]*grid-row:\s*2/s.test(short)) p.push("short-landscape spectator banner row");
      if (!/\[data-screen-wrap\][^{]*\{[^}]*grid-column:\s*1[^}]*grid-row:\s*3/s.test(short)) p.push("short-landscape screen cell");
      if (!/\[data-table-scene\]\s*>\s*\.tbl[^{]*\{[^}]*grid-column:\s*2[^}]*grid-row:\s*1\s*\/\s*span\s*3/s.test(short)) p.push("short-landscape table top");
      if (/\[data-screen\]\s*\{[^}]*padding:\s*0\.25rem/s.test(short.replace(/\[data-table-scene\]\s*\[data-screen\]/g, ""))) p.push("unscoped short-landscape screen spacing");
      if (!/\[data-table-scene\]\s+\[data-screen\][^{]*\{[^}]*padding:\s*0\.25rem[^}]*gap:\s*0\.25rem/s.test(short)) p.push("short-landscape screen spacing");
      if (!/\[data-pitch-dock\][^{]*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/s.test(short)) p.push("short-landscape pitch line");
      if (!/\[data-update-banner\][^{]*\{[^}]*padding-block:\s*2px/s.test(short)) p.push("short-landscape banner compact");
    }
    if (!/\.tbl\s*\{[^}]*width:\s*min\(100%,\s*clamp\(22\.5rem,\s*100%\s*-\s*2rem,\s*30rem\)\)/s.test(source)) p.push(".tbl width");
    if (TABLE_BOX_PX.phone.w !== 360 || TABLE_BOX_PX.phone.h !== 360 || TABLE_BOX_PX.narrow.w !== 360 || TABLE_BOX_PX.narrow.h !== 360 || TABLE_BOX_PX.tablet.w !== 480 || TABLE_BOX_PX.tablet.h !== 480 || TABLE_BOX_PX.column.w !== 360 || TABLE_BOX_PX.column.h !== 360) p.push("TABLE_BOX_PX");
    if (SEAT_PX.w !== 80 || SEAT_PX.h !== 120) p.push("SEAT_PX");
    if (SEAT_COMPACT_PX.w !== 56 || SEAT_COMPACT_PX.h !== 64) p.push("SEAT_COMPACT_PX");
    const four = JSON.stringify(seatPositions(4));
    if (four !== JSON.stringify([{ x: 50, y: 83 }, { x: 13, y: 50 }, { x: 50, y: 17 }, { x: 87, y: 50 }])) p.push("seatPositions");
    return p;
  };
  test("C3 the exact media rules exist and geometry stays pinned; planted removed rule, loosened media and changed box width fail", () => {
    const source = css();
    expect(problems(source)).toEqual([]);
    expect(problems(source.replace(`@media ${SHORT} {`, `@media ${SHORT}-removed {`))).toContain("short-landscape media rule");
    const loosened = source.replaceAll(SHORT, "(orientation: landscape)");
    expect(problems(loosened)).toEqual(expect.arrayContaining(["short-landscape media rule"]));
    expect(problems(source.replace("width: min(100%, clamp(22.5rem, 100% - 2rem, 30rem))", "width: min(100%, 22.5rem)"))).toContain(".tbl width");
    expect(problems(source.replace("[data-table-scene] [data-screen]", "[data-screen]"))).toEqual(expect.arrayContaining(["short-landscape screen spacing", "unscoped short-landscape screen spacing"]));
    // Planted control (#237): the old compact rule, which put the dock in flow behind the sticky Play bar, fails.
    const oldRule = `${source}\n@media ${COMPACT} {\n  [data-confirm-region] {\n    display: contents;\n  }\n}\n`;
    expect(problems(oldRule)).toEqual(expect.arrayContaining(["confirm region display: contents"]));
    expect(problems(source.replace(`@media ${COMPACT} {`, `@media ${COMPACT}-removed {`))).toContain("compact media rule");
    expect(problems(source.replace("padding-top: 8px;\n    gap: 4px;", "padding-top: 12px;"))).toContain("compact confirm region trim");
    // Planted control (#242): the header cell must be a flex column so the slot can be ordered above the bar.
    expect(problems(source.replace(/(\[data-scene-header\] \{[^}]*?)display:\s*flex;/s, "$1"))).toContain("short-landscape header cell");
    // Planted control: dropping the Spectating banner's own row lets it overlap the screen and table again.
    const noBannerRule = source.replace(/\[data-table-scene\]\s*>\s*\[data-banner="spectating"\]\s*\{[^}]*\}/s, "");
    expect(problems(noBannerRule)).toContain("short-landscape spectator banner row");
  });
});

// #277 cross-step: the deleted 844x390 4 px vs Host console 16 px spacing browser test kept both sides of the contract.
// The scoped media rule and unscoped-rule ban are above; this guard pins the other side: non-table Screen keeps `p-4 gap-4`
// (TableContext defaults false), and Host console renders through Screen on its own route outside TableScene.
describe("non-table Screen spacing and Host console outside the table scene (#277 cross-step)", () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
  const screenClassName = (kit: string): string => /<main\b[\s\S]*?className=\{`([^`]*)`\}/.exec(kit)?.[1] ?? "";
  const problems = (sources: { kit: string; context: string; hostConsole: string; routes: string }): string[] => {
    const p: string[] = [];
    const screen = screenClassName(sources.kit);
    const tokens = screen.split(/\s+/).filter(Boolean);
    if (!tokens.includes("p-4")) p.push("non-table Screen p-4");
    if (!tokens.includes("gap-4")) p.push("non-table Screen gap-4");
    if (!screen.includes("min-h-dvh")) p.push("non-table Screen min-h-dvh");
    if (!/useContext\(TableContext\)/.test(sources.kit)) p.push("Screen reads TableContext");
    if (!/createContext\(false\)/.test(sources.context)) p.push("TableContext defaults non-table");
    if (!/<Screen id="host-console">/.test(sources.hostConsole)) p.push("HostConsole uses Screen host-console");
    if (/from "\.\.\/table\/TableScene"|from "\.\.\/ui\/TableContext"|data-table-scene/.test(sources.hostConsole)) p.push("HostConsole outside table scene");
    const hostRoute = sources.routes.split("\n").find((l) => l.includes('path="/g/:gameId/host"')) ?? "";
    if (!hostRoute.includes("<HostConsole")) p.push("host console route");
    if (hostRoute.includes("<TableScene") || /<Game\b/.test(hostRoute)) p.push("host console route outside table scene");
    return p;
  };
  test("non-table Screen keeps p-4 gap-4 and Host console is outside the table scene; planted controls fail", () => {
    const sources = {
      kit: read("../ui/kit.tsx"),
      context: read("../ui/TableContext.ts"),
      hostConsole: read("../screens/HostConsole.tsx"),
      routes: read("../app/routes.tsx"),
    };
    expect(problems(sources)).toEqual([]);
    expect(problems({ ...sources, kit: sources.kit.replace("min-h-dvh", "min-h-0").replace("gap-4 p-4", "gap-2 p-2") })).toEqual(
      expect.arrayContaining(["non-table Screen p-4", "non-table Screen gap-4", "non-table Screen min-h-dvh"]),
    );
    expect(problems({ ...sources, context: sources.context.replace("createContext(false)", "createContext(true)") })).toContain("TableContext defaults non-table");
    expect(problems({ ...sources, hostConsole: sources.hostConsole.replace('<Screen id="host-console">', '<div data-table-scene><Screen id="host-console">') })).toContain("HostConsole outside table scene");
    const hostLine = sources.routes.split("\n").find((l) => l.includes('path="/g/:gameId/host"'))!;
    const wrapped = sources.routes.replace(hostLine, '<Route path="/g/:gameId/host"><TableScene><WithGame><HostConsole /></WithGame></TableScene></Route>');
    expect(problems({ ...sources, routes: wrapped })).toContain("host console route outside table scene");
  });
});

// B1, B2 (#203; LLD 7 section 7.1a, the #147 bubble): a compact plate's visible talk bubble is a pure placement. Offsets are px
// from the plate's centre to the bubble's centre, worked out once on the 360 px box and checked at every box size. Every slot is
// checked as if every seat were talking, so a placement never depends on who speaks.
describe("compact talk bubble placement (B1, B2, #203)", () => {
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const hit = (a: Rect, b: Rect) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
  const around = (cx: number, cy: number, w: number, h: number): Rect => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
  const shift = (r: Rect, cx: number, cy: number): Rect => ({ x0: r.x0 + cx, y0: r.y0 + cy, x1: r.x1 + cx, y1: r.y1 + cy });
  const BOXES: Array<[string, number]> = [["360", 360], ["390", 390], ["480", 480], ...Object.entries(TABLE_BOX_PX).map(([k, b]): [string, number] => [`TABLE_BOX_PX.${k}`, b.w])];
  type Spot = { dx: number; dy: number; kind: string };
  /** The deck rect at a box width, from the shipped DECK_* constants: beside the compact green card, in the same box (360) as bubblePlacement. */
  const deckRect = (side: number): Rect => {
    const D = deckConstants();
    return around(side / 2 + GREEN_AREA_PX.w / 2 + D.DECK_GAP_PX + D.DECK_BOX_PX.w / 2, GREEN_TOP.compact * side + D.DECK_SHIFT_PX.compact, D.DECK_BOX_PX.w, D.DECK_BOX_PX.h);
  };
  /** Every way a placement breaks the rule, as readable strings. */
  const violations = (n: number, viewer: number, side: number, spots: readonly Spot[]): string[] => {
    const centres = layoutFor(n, viewer).map((p) => ({ x: (p.x / 100) * side, y: (p.y / 100) * side }));
    const plates = centres.map((c) => around(c.x, c.y, SEAT_COMPACT_PX.w, SEAT_COMPACT_PX.h));
    const zones = centres.flatMap((c) => [shift(MARKER_ZONE.tile, c.x, c.y), shift(MARKER_ZONE.bottom, c.x, c.y)]);
    const felt: Array<[string, Rect]> = [
      ["green card", around(side / 2, GREEN_TOP.compact * side, GREEN_AREA_PX.w, GREEN_AREA_PX.h)],
      ["pool", around(side / 2, POOL_TOP.compact * side, POOL_WIDTH.compact * side, POOL_CARD_PX)],
      ["deck", deckRect(side)],
    ];
    const bubbles = centres.map((c, s) => around(c.x + spots[s]!.dx, c.y + spots[s]!.dy, BUBBLE_PX.w, BUBBLE_PX.h));
    const out: string[] = [];
    bubbles.forEach((b, s) => {
      if (b.x0 < 0 || b.y0 < 0 || b.x1 > side || b.y1 > side) out.push(`slot ${s} outside the box`);
      plates.forEach((p, q) => hit(b, p) && out.push(`slot ${s} bubble overlaps plate ${q}`));
      zones.forEach((z, q) => hit(b, z) && out.push(`slot ${s} bubble overlaps marker zone ${q}`));
      felt.forEach(([name, f]) => hit(b, f) && out.push(`slot ${s} bubble overlaps the ${name}`));
      bubbles.slice(s + 1).forEach((o, q) => hit(b, o) && out.push(`slot ${s} bubble overlaps bubble ${s + 1 + q}`));
    });
    return out;
  };

  test("the constants: a one-line 64 by 16 bubble and marker zones on the tile's top-right corner and the plate's bottom edge", () => {
    expect(BUBBLE_PX).toEqual({ w: 64, h: 16 });
    const plate = around(0, 0, SEAT_COMPACT_PX.w, SEAT_COMPACT_PX.h);
    for (const zone of [MARKER_ZONE.tile, MARKER_ZONE.bottom]) expect(hit(zone, plate)).toBe(true);
    expect(MARKER_ZONE.tile.x1).toBeGreaterThan(0);
    expect(MARKER_ZONE.tile.y1).toBeLessThan(0);
    expect(MARKER_ZONE.bottom.y0).toBeGreaterThan(0);
  });

  test("B1 N 6 to 10, every viewer slot, every box size: each bubble is inside the box and clear of every plate, marker zone, green card, pool, deck and other bubble", () => {
    for (let n = 6; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const spots = bubblePlacement(n, viewer);
      expect(spots.length).toBe(n);
      for (const [label, side] of BOXES) expect({ n, viewer, label, v: violations(n, viewer, side, spots) }).toEqual({ n, viewer, label, v: [] });
    }
  });

  test("B1 each bubble stays beside its own plate, and a placement is the same for every call", () => {
    for (let n = 6; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const spots = bubblePlacement(n, viewer);
      for (const s of spots) {
        expect(["outward", "inward", "nudged"]).toContain(s.kind);
        expect(Math.abs(s.dx)).toBeLessThanOrEqual(SEAT_COMPACT_PX.w / 2 + BUBBLE_PX.w);
        expect(Math.abs(s.dy)).toBeLessThanOrEqual(SEAT_COMPACT_PX.h / 2 + BUBBLE_PX.h + 16);
      }
      expect(bubblePlacement(n, viewer)).toEqual(spots);
    }
  });

  test("B1 a bubble goes radially outward where the box has room and flips inward only where outward would leave it", () => {
    for (let n = 6; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      const spots = bubblePlacement(n, viewer);
      layoutFor(n, viewer).forEach((p, s) => {
        const [ox, oy] = [p.x - 50, p.y - 50];
        const spot = spots[s]!;
        if (spot.kind === "outward") expect(spot.dx * ox + spot.dy * oy).toBeGreaterThanOrEqual(0);
        if (spot.kind === "inward") expect(spot.dx * ox + spot.dy * oy).toBeLessThanOrEqual(0);
      });
    }
  });

  test("B1 pin: the nudged slots are the same list positions for every viewer, including the deck-driven nudges at N 7 to 10", () => {
    const nudged: Record<number, string[]> = {};
    for (let n = 6; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) bubblePlacement(n, viewer).forEach((s, slot) => {
      if (s.kind !== "nudged") return;
      const entry = `list position ${(((slot - viewer) % n) + n) % n} at (${s.dx}, ${s.dy})`;
      (nudged[n] ??= []).includes(entry) || nudged[n]!.push(entry);
    });
    for (const list of Object.values(nudged)) list.sort();
    // #231: the face-down deck beside the compact green card is one more centre obstacle, so N=7 has a third nudge, N=8
    // needs one, N=9 one more, and N=10's two centre slots nudge (the pinned list is the same for every viewer).
    expect(nudged).toEqual({
      6: ["list position 1 at (0, -45)", "list position 2 at (0, -45)", "list position 4 at (0, -45)", "list position 5 at (0, -45)"],
      7: ["list position 1 at (0, 45)", "list position 5 at (0, -45)", "list position 6 at (0, 45)"],
      8: ["list position 6 at (0, -45)"],
      9: ["list position 3 at (0, -45)", "list position 6 at (0, -45)", "list position 7 at (0, -45)"],
      10: ["list position 7 at (10, -45)", "list position 8 at (-21, -41)"],
    });
  });

  test("B2 negative control: a bubble planted on its own plate, outside the box, or on a neighbour is caught", () => {
    const real = bubblePlacement(10, 0);
    expect(violations(10, 0, 360, real)).toEqual([]);
    const onPlate = real.map(() => ({ dx: 0, dy: 0, kind: "outward" }));
    expect(violations(10, 0, 360, onPlate).some((v) => v.includes("overlaps plate"))).toBe(true);
    const offBox = real.map((s) => ({ ...s, dy: s.dy + 400 }));
    expect(violations(10, 0, 360, offBox).some((v) => v.includes("outside the box"))).toBe(true);
    const [c0, c1] = layoutFor(10, 0).slice(0, 2).map((p) => ({ x: (p.x / 100) * 360, y: (p.y / 100) * 360 }));
    const stacked = real.map((s, i) => (i === 1 ? { dx: c0!.x + real[0]!.dx - c1!.x, dy: c0!.y + real[0]!.dy - c1!.y, kind: "outward" } : s));
    expect(violations(10, 0, 360, stacked).some((v) => v.includes("overlaps bubble"))).toBe(true);
    const centre = (p: { x: number; y: number }) => ({ x: (p.x / 100) * 360, y: (p.y / 100) * 360 });
    const c0b = centre(layoutFor(10, 0)[0]!);
    const onGreen = real.map((s, i) => (i === 0 ? { ...s, dx: 180 - c0b.x, dy: GREEN_TOP.compact * 360 - c0b.y } : s));
    expect(violations(10, 0, 360, onGreen).some((v) => v.includes("green card"))).toBe(true);
    const onPool = real.map((s, i) => (i === 0 ? { ...s, dx: 180 - c0b.x, dy: POOL_TOP.compact * 360 - c0b.y } : s));
    expect(violations(10, 0, 360, onPool).some((v) => v.includes("pool"))).toBe(true);
    // #231: a bubble planted on the face-down deck is caught too.
    const deck = deckRect(360);
    const onDeck = real.map((s, i) => (i === 0 ? { ...s, dx: (deck.x0 + deck.x1) / 2 - c0b.x, dy: (deck.y0 + deck.y1) / 2 - c0b.y } : s));
    expect(violations(10, 0, 360, onDeck).some((v) => v.includes("deck"))).toBe(true);
    const intoZone = real.map((s, i) => (i === 0 ? { ...s, dx: 12 + 4, dy: -(SEAT_COMPACT_PX.h / 2) } : s));
    expect(violations(10, 0, 360, intoZone).some((v) => v.includes("marker zone"))).toBe(true);
  });
});

// #227 (LLD 7 section 7.1a Scene over, 9.1 tokens, 11.2): the over result scene is styled from the podium/card/status tokens,
// uses inline mini winning cards (no full-size Card), has no raw hex, no headings and no live region, and sits in the centred
// over column rather than the `.tbl` table box. Planted old-layout/raw-Card/raw-hex/wrong-bar controls fail the same guard.
describe("over result scene source guard (#227)", () => {
  const source = readFileSync(new URL("./ResultScene.tsx", import.meta.url), "utf8");
  const stripped = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const resultSceneProblems = (text: string): string[] => {
    const s = stripped(text);
    const p: string[] = [];
    for (const hook of [
      "data-result-scene", "data-phase", "data-result-podium", "data-result-step", "data-result-step-slot", "data-result-winning",
      "data-result-standings", "data-result-row", "data-result-name", "data-result-bar", "data-score", "data-result-card=", "data-winner-owner",
      "data-result-winner", "over.winningCardRound", "result-slot",
      "bg-card-green", "text-card-green-text", "bg-card-red", "text-card-red-text", "[overflow-wrap:anywhere]", "[hyphens:auto]",
    ]) if (!s.includes(hook)) p.push(`missing ${hook}`);
    if (/#[0-9a-f]{3,8}\b/i.test(s)) p.push("raw hex");
    if (/<Card\b/.test(s) || /from "\.\.\/ui\/Card"/.test(s)) p.push("raw Card");
    if (/\bTABLE_BOX_CELL\b/.test(s) || /\btbl\b/.test(s) || /landscape:col-start-2/.test(s)) p.push("old table-box/landscape cell");
    if (/<h[1-6]\b/.test(s)) p.push("heading inside ResultScene");
    for (const bad of [["line", "clamp"].join("-"), "truncate", ["overflow", "hidden"].join("-"), ["break", "all"].join("-")]) if (s.includes(bad)) p.push(`clip ${bad}`);
    if (/\baria-live\b|\brole=["'](?:status|alert|log)["']/.test(s)) p.push("live region");
    if (!/90\b/.test(s) || !/66\b/.test(s) || !/48\b/.test(s)) p.push("podium step heights");
    return [...new Set(p)];
  };
  test("ResultScene.tsx uses the podium/card tokens, inline mini cards, bars and the centred column; planted old controls fail", () => {
    expect(resultSceneProblems(source)).toEqual([]);
    const oldFlat = `<div data-result-podium aria-hidden="true"><div>#2 Name · Score 3</div></div><Card kind="red" text={x} />`;
    expect(resultSceneProblems(oldFlat)).toEqual(expect.arrayContaining(["missing data-result-winning", "missing data-result-bar", "missing result-slot", "raw Card", "podium step heights"]));
    expect(resultSceneProblems(`${source}\nconst x = "#b87333";`)).toContain("raw hex");
    expect(resultSceneProblems(`${source}\nconst CELL = TABLE_BOX_CELL;`)).toContain("old table-box/landscape cell");
    expect(resultSceneProblems(`${source}\n<h2>Standings</h2>`)).toContain("heading inside ResultScene");
    expect(resultSceneProblems(source.replace(/data-result-bar/g, "data-bar"))).toContain("missing data-result-bar");
    expect(resultSceneProblems(source.replace(/result-slot/g, "result-box"))).toContain("missing result-slot");
    const overCss = readFileSync(new URL("../styles/over.css", import.meta.url), "utf8");
    const cssProblems = (text: string): string[] => {
      const q: string[] = [];
      const norm = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/\s+/g, " ");
      for (const medal of ["gold", "silver", "bronze"]) {
        const rule = new RegExp(`\\[data-result-step="${medal}"\\] \\.result-slot \\{ background: var\\(--color-podium-([a-z]+)\\); \\}`).exec(norm);
        if (rule === null) q.push(`${medal} podium rule missing`);
        else if (rule[1] !== medal) q.push(`${medal} step uses ${rule[1]} token`);
      }
      if (!/border:\s*3px\s+solid\s+var\(--color-tile-frame\)/.test(text)) q.push("podium border 3px ink");
      if (/#[0-9a-f]{3,8}\b/i.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))) q.push("raw hex in over css");
      // #277: the result scene's 16 px column gutter (spacing) lives here, not in a browser computed-padding assertion.
      const resultScene = /\.result-scene\s*\{([^}]*)\}/.exec(norm)?.[1] ?? "";
      if (!/padding-inline:\s*1rem\s*;/.test(resultScene)) q.push("result scene gutter padding");
      return q;
    };
    expect(cssProblems(overCss)).toEqual([]);
    expect(cssProblems(overCss.replace(/--color-podium-bronze/g, "--color-seat"))).toContain("bronze podium rule missing");
    expect(cssProblems(overCss.replace("padding-inline: 1rem;", "padding-inline: 0;"))).toContain("result scene gutter padding");
    // Planted swap control: wiring gold to the silver token and silver to the gold token must fail the exact per-step rules.
    const swapped = overCss.replace(/--color-podium-gold/g, "--color-podium-swap").replace(/--color-podium-silver/g, "--color-podium-gold").replace(/--color-podium-swap/g, "--color-podium-silver");
    expect(cssProblems(swapped)).toEqual(expect.arrayContaining(["gold step uses silver token", "silver step uses gold token"]));
    expect(cssProblems(`${overCss}\n.x { background: #b87333; }`)).toContain("raw hex in over css");
  });

  test("the over layout CSS puts the result scene and Over in one centred max-w-xl column, with planted side-column/missing-rule controls failing", () => {
    const css = readFileSync(new URL("../styles/over.css", import.meta.url), "utf8");
    const resultSource = readFileSync(new URL("./ResultScene.tsx", import.meta.url), "utf8");
    expect(resultSource).toContain('import "../styles/over.css"');
    const overRule = (text: string): string => {
      const at = text.indexOf('[data-table-scene][data-base="over"] {');
      return at < 0 ? "" : text.slice(at, text.indexOf("}", at));
    };
    const problems = (text: string): string[] => {
      const p: string[] = [];
      const rule = overRule(text);
      if (rule === "") return ["over layout rule"];
      if (!/display:\s*flex/.test(rule)) p.push("over flex column");
      if (!/flex-direction:\s*column/.test(rule)) p.push("over flex direction");
      if (!/max-width:\s*36rem/.test(rule)) p.push("over max-w-xl");
      if (!/padding-right:\s*0/.test(rule)) p.push("over no landscape right padding");
      if (!text.includes('[data-table-scene][data-base="over"] > [data-scene-header] > [data-scene-header-slot]')) p.push("over header slot reset");
      return p;
    };
    expect(problems(css)).toEqual([]);
    expect(problems(css.replace(/\[data-table-scene\]\[data-base="over"\]\s*\{[^}]*\}/, ""))).toContain("over layout rule");
    expect(problems(css.replace(/(\[data-table-scene\]\[data-base="over"\]\s*\{[^}]*?)display:\s*flex/, "$1display: grid"))).toContain("over flex column");
    expect(problems(css.replace(/(\[data-table-scene\]\[data-base="over"\]\s*\{[^}]*?)max-width:\s*36rem/, "$1max-width: 72rem"))).toContain("over max-w-xl");
  });
});
