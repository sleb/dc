import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { tableViewOf, pid } from "../../test/tableFixtures";
import { assignSlots, HEADER_BUDGET_PX, LANDSCAPE_VIEWPORT_H, layoutFor, SCREEN_FIRST_BLOCK_PX, SEAT_LINES_PX, SEAT_PX, seatHeightCss, seatPositions, seatWidthCss, TABLE_BOX_PX, viewerSlotOf, type Orientation, type SlotPlayer } from "./slots";

// V1 and V2 (LLD 7 section 7.1a Slots): the slot rule and the layout are pure functions of the current view.
const seat = (joinOrder: number, departure: SlotPlayer["departure"] = null): SlotPlayer => ({
  id: pid(joinOrder), joinOrder, status: departure ? "left" : "active", departure,
});
const roster = (count: number, departures: Record<number, SlotPlayer["departure"]> = {}) =>
  Array.from({ length: count }, (_, i) => seat(i, departures[i] ?? null));
const slotsOf = (players: SlotPlayer[]) => Object.fromEntries(players.map((p, i) => [i, assignSlots(players).slotOf.get(p.id)]));
const ORIENTATIONS: Orientation[] = ["portrait", "landscape"];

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

describe("seatPositions (V2)", () => {
  test("the LLD coordinates for 3, 4 and 10 seats", () => {
    const pts = (n: number, o: Orientation) => seatPositions(n, o).map((p) => [p.x, p.y]);
    expect(pts(3, "portrait")).toEqual([[50, 86], [14, 30], [86, 30]]);
    expect(pts(3, "landscape")).toEqual(pts(3, "portrait"));
    expect(pts(4, "landscape")).toEqual([[50, 86], [12, 50], [50, 14], [88, 50]]);
    expect(pts(10, "landscape")).toEqual([[50, 84], [30, 84], [10, 84], [10, 16], [30, 16], [50, 16], [70, 16], [90, 16], [90, 84], [70, 84]]);
    expect(pts(10, "portrait")).toEqual([[14, 88], [14, 69], [14, 50], [14, 31], [14, 12], [86, 12], [86, 31], [86, 50], [86, 69], [86, 88]]);
  });

  test("5 and 6 seats sit on the ellipse, in both orientations", () => {
    for (const n of [5, 6]) for (const o of ORIENTATIONS) {
      const expected = Array.from({ length: n }, (_, k) => ({ x: Math.round(50 - 38 * Math.sin((2 * Math.PI * k) / n)), y: Math.round(50 + 36 * Math.cos((2 * Math.PI * k) / n)) }));
      expect(seatPositions(n, o)).toEqual(expected);
    }
  });

  test("7 to 9 seats take entry floor(10k/N) of the 10-seat list of the same orientation", () => {
    for (const n of [7, 8, 9]) for (const o of ORIENTATIONS) {
      const ten = seatPositions(10, o);
      expect(seatPositions(n, o)).toEqual(Array.from({ length: n }, (_, k) => ten[Math.floor((10 * k) / n)]!));
    }
  });

  test("one or two seats (a lobby) put the viewer at the bottom", () => {
    expect(seatPositions(1, "portrait")).toEqual([{ x: 50, y: 86 }]);
    expect(seatPositions(2, "landscape")).toEqual([{ x: 50, y: 86 }, { x: 50, y: 14 }]);
  });

  test("N is clamped to 1..10", () => {
    expect(seatPositions(14, "landscape")).toEqual(seatPositions(10, "landscape"));
  });
});

describe("layoutFor (V2)", () => {
  test("property: for N 3 to 10, both orientations and every viewerSlot the viewer is at maximum y, positions are distinct and in bounds", () => {
    for (let n = 3; n <= 10; n++) for (const o of ORIENTATIONS) for (let viewer = 0; viewer < n; viewer++) {
      const layout = layoutFor(n, o, viewer);
      expect(layout.length).toBe(n);
      expect(layout[viewer]!.y).toBe(Math.max(...layout.map((p) => p.y)));
      expect(new Set(layout.map((p) => `${p.x},${p.y}`)).size).toBe(n);
      for (const p of layout) {
        expect(p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100).toBe(true);
      }
    }
  });

  test("slot s sits at list position (s - viewerSlot) mod N", () => {
    fc.assert(fc.property(fc.integer({ min: 3, max: 10 }), fc.integer({ min: 0, max: 9 }), fc.constantFrom(...ORIENTATIONS), (n, v, o) => {
      const viewer = v % n;
      const base = seatPositions(n, o);
      const layout = layoutFor(n, o, viewer);
      for (let s = 0; s < n; s++) expect(layout[s]).toEqual(base[(((s - viewer) % n) + n) % n]!);
    }));
  });
});

// V7: the seat boxes of every N fit the table box at 360x800 and 390x844 (portrait) and 1280x720 (landscape): no overlap,
// nothing out. Sizes are the CSS strings `Seat` really sets, parsed here.
describe("geometry (V7)", () => {
  /** Evaluates `min(Xrem, Y%)` at a box width. */
  const cssWidth = (o: Orientation, boxWidth: number): number => {
    const css = seatWidthCss(o);
    const m = /^min\(([\d.]+)rem, ([\d.]+)%\)$/.exec(css);
    if (m === null) throw new Error(`unexpected seat width ${css}`);
    return Math.min(Number(m[1]) * 16, (Number(m[2]) / 100) * boxWidth);
  };
  const cssHeight = (o: Orientation): number => Number(/^([\d.]+)rem$/.exec(seatHeightCss(o))![1]) * 16;
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  const rects = (n: number, o: Orientation, viewer: number, key: keyof typeof TABLE_BOX_PX): Rect[] => {
    const box = TABLE_BOX_PX[key];
    const w = cssWidth(o, box.w);
    const h = cssHeight(o);
    return layoutFor(n, o, viewer).map((p) => {
      const cx = (p.x / 100) * box.w;
      const cy = (p.y / 100) * box.h;
      return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
    });
  };
  for (const [o, key, label] of [["portrait", "portrait", "390x844"], ["landscape", "landscape", "1280x720"], ["portrait", "narrow", "360x800"]] as const) {
    test(`${label}: every N from 3 to 10 and every viewer slot has no overlap and stays inside the box`, () => {
      const box = TABLE_BOX_PX[key];
      for (let n = 3; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
        const all = rects(n, o, viewer, key);
        all.forEach((r, i) => {
          expect(r.x0 >= -0.01 && r.y0 >= -0.01 && r.x1 <= box.w + 0.01 && r.y1 <= box.h + 0.01, `${label} N=${n}`).toBe(true);
          for (const q of all.slice(i + 1)) expect(r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1, `${label} N=${n} overlap`).toBe(false);
        });
      }
    });
  }
  test("the boxes are the viewports' columns, and the narrow seat is clamped by its share of the box", () => {
    expect(TABLE_BOX_PX.portrait.w).toBe(390);
    expect(TABLE_BOX_PX.landscape.w).toBe(896);
    expect(TABLE_BOX_PX.narrow.w).toBe(360);
    expect(cssWidth("portrait", 360)).toBeLessThan(SEAT_PX.portrait.w);
    expect(cssWidth("portrait", 896)).toBe(SEAT_PX.portrait.w);
    expect(cssWidth("landscape", 896)).toBe(SEAT_PX.landscape.w);
  });
  test("each orientation's stacked lines (border and padding, badges, name, score, caption, gaps) fit the seat height", () => {
    for (const o of ["portrait", "landscape"] as const) {
      const lines = SEAT_LINES_PX[o];
      expect(Object.values(lines).reduce((a, b) => a + b, 0), o).toBeLessThanOrEqual(SEAT_PX[o].h);
    }
    expect(SEAT_LINES_PX.portrait.badges).toBeGreaterThanOrEqual(3 * 12 + 2); // three 12 px badges stacked, and the gaps
    expect(Number(SEAT_LINES_PX.portrait.caption)).toBe(3 * 13);
    expect(Number(SEAT_LINES_PX.landscape.caption)).toBe(2 * 13);
    expect(Number(SEAT_LINES_PX.landscape.badges)).toBe(12); // one row: judge, leader and host fit side by side in the wide seat
  });
  test("at 1280x720 the landscape table, the header and the screen's first block fit the viewport", () => {
    expect(TABLE_BOX_PX.landscape.h + HEADER_BUDGET_PX + SCREEN_FIRST_BLOCK_PX).toBeLessThanOrEqual(LANDSCAPE_VIEWPORT_H);
  });
  test("TableScene writes the box heights TABLE_BOX_PX names", () => {
    const source = readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8");
    expect(source).toContain(`h-[${TABLE_BOX_PX.portrait.h / 16}rem] landscape:h-[${TABLE_BOX_PX.landscape.h / 16}rem]`);
  });
});
