import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { pid } from "../../test/tableFixtures";
import { MARKER_ZONE, bubblePlacement, BUBBLE_PX } from "./bubbles";
import { Seat } from "./Seat";
import type { SeatModel } from "./selectTable";
import { TABLE_BOX_PX } from "./box";
import { layoutFor, SEAT_COMPACT_LINES_PX, SEAT_COMPACT_PX, SEAT_TILE_PX } from "./slots";

// #219 M3 and M4 (B1 style): the compact plate's leader, host and late-joiner chip row sits inside `MARKER_ZONE.bottom`, clear of
// every other plate, every other chip row and every talk bubble, from the styles `Seat` really renders. The plate's border is 1 px.
type Rect = { x0: number; y0: number; x1: number; y1: number };
const hit = (a: Rect, b: Rect) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
const overlap = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const inside = (a: Rect, z: Rect) => a.x0 >= z.x0 && a.x1 <= z.x1 && a.y0 >= z.y0 && a.y1 <= z.y1;
const around = (cx: number, cy: number, w: number, h: number): Rect => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
const shift = (r: Rect, cx: number, cy: number): Rect => ({ x0: r.x0 + cx, y0: r.y0 + cy, x1: r.x1 + cx, y1: r.y1 + cy });
const BORDER = 1;
const BOXES: Array<[string, number]> = [["360", 360], ["390", 390], ["480", 480], ...Object.entries(TABLE_BOX_PX).map(([k, b]): [string, number] => [`TABLE_BOX_PX.${k}`, b.w])];

const model = (o: Partial<SeatModel> = {}): SeatModel => ({
  id: pid(1), name: "Quinn", score: 3, status: "writing", joinOrder: 1, isHost: true, isJudge: false, isViewer: false, leader: true,
  departure: null, progress: null, slot: 1, played: false, sittingOut: false, talk: null, ...o,
});
const px = (v: string): number => Number.parseFloat(v);

/** The chip row of a full three-chip plate (leader, host, late), in px from the plate's centre, read from the rendered styles. */
function chipRow(): Rect {
  const { container } = render(<ol><Seat seat={model()} base="submitting" at={{ x: 50, y: 50 }} density="compact" /></ol>);
  const row = container.querySelector<HTMLElement>("li [data-marks]")!;
  const chips = [...row.querySelectorAll<HTMLElement>("[data-glyph]")];
  expect(chips.length).toBe(3);
  const [w, h] = [px(chips[0]!.style.width), px(chips[0]!.style.height)];
  const gap = px(row.style.columnGap);
  const total = chips.length * w + (chips.length - 1) * gap;
  const bottom = px(row.style.bottom);
  const y1 = SEAT_COMPACT_PX.h / 2 - BORDER - bottom;
  return { x0: -total / 2, y0: y1 - h, x1: total / 2, y1 };
}

/** Every way a chip row breaks the rule, as readable strings. */
const violations = (row: Rect, n: number, viewer: number, side: number): string[] => {
  const centres = layoutFor(n, viewer).map((p) => ({ x: (p.x / 100) * side, y: (p.y / 100) * side }));
  const plates = centres.map((c) => around(c.x, c.y, SEAT_COMPACT_PX.w, SEAT_COMPACT_PX.h));
  const rows = centres.map((c) => shift(row, c.x, c.y));
  const spots = bubblePlacement(n, viewer);
  const bubbles = centres.map((c, s) => around(c.x + spots[s]!.dx, c.y + spots[s]!.dy, BUBBLE_PX.w, BUBBLE_PX.h));
  const out: string[] = [];
  if (!inside(row, MARKER_ZONE.bottom)) out.push("row outside MARKER_ZONE.bottom");
  rows.forEach((r, s) => {
    if (r.x0 < 0 || r.y0 < 0 || r.x1 > side || r.y1 > side) out.push(`slot ${s} row outside the box`);
    plates.forEach((p, q) => q !== s && hit(r, p) && out.push(`slot ${s} row overlaps plate ${q}`));
    rows.slice(s + 1).forEach((o, q) => hit(r, o) && out.push(`slot ${s} row overlaps row ${s + 1 + q}`));
    bubbles.forEach((b, q) => hit(r, b) && out.push(`slot ${s} row overlaps bubble ${q}`));
  });
  return out;
};

describe("compact marker chip row geometry (#219, M3 and M4)", () => {
  test("M3 the rendered row is a centred 10 px tall row of up to three chips inside MARKER_ZONE.bottom, straddling the plate's bottom edge", () => {
    const row = chipRow();
    expect(row.y1 - row.y0).toBe(10);
    expect(inside(row, MARKER_ZONE.bottom)).toBe(true);
    expect(row.y1).toBeGreaterThan(SEAT_COMPACT_PX.h / 2);
    expect(row.x1 - row.x0).toBeLessThanOrEqual(SEAT_COMPACT_PX.w);
    expect(row.x0 + row.x1).toBe(0);
  });

  test("M3 N 6 to 10, every viewer slot, every box size: the row is clear of every other plate, row and talk bubble and inside the box", () => {
    const row = chipRow();
    for (let n = 6; n <= 10; n++) for (let viewer = 0; viewer < n; viewer++) {
      for (const [label, side] of BOXES) expect({ n, viewer, label, v: violations(row, n, viewer, side) }).toEqual({ n, viewer, label, v: [] });
    }
  });

  test("M4 negative control: a 12 px row, or one pushed into a neighbour or a bubble, is caught", () => {
    const real = chipRow();
    expect(violations(real, 10, 0, 360)).toEqual([]);
    expect(violations({ ...real, y1: real.y1 + 2 }, 10, 0, 360).length).toBeGreaterThan(0);
    expect(violations({ ...real, y1: real.y1 + 4, y0: real.y0 + 4 }, 10, 0, 360)).toContain("row outside MARKER_ZONE.bottom");
    expect(violations({ ...real, y0: real.y0 + 20, y1: real.y1 + 20 }, 10, 0, 360).some((v) => v.includes("overlaps plate") || v.includes("overlaps row") || v.includes("outside"))).toBe(true);
    const spot = bubblePlacement(10, 0)[0]!;
    expect(violations(shift(real, spot.dx, spot.dy - (real.y0 + real.y1) / 2), 10, 0, 360).some((v) => v.includes("overlaps bubble"))).toBe(true);
  });
});

// The chip row (y 26 to 36 from the plate's centre) must not cover the plate's own name or score line, nor the
// writing meter. Rects come from the rendered DOM: flow children stack in order from the content box's top (the 1 px border and
// padding), each at its known height; an `absolute` child sits at its inline `top`, `left` and `right`.
describe("compact plate: chip row clear of the plate's own text and meter (#219)", () => {
  const progress = { saved: { red: 4, green: 0 }, target: { red: 10, green: 0 } } as unknown as SeatModel["progress"];
  const plateOf = (o: Partial<SeatModel>, base: "writing" | "submitting" | "lobby"): { name: Rect; score: Rect; meter: Rect | null; chips: Rect } => {
    const { container } = render(<ol><Seat seat={model(o)} base={base} at={{ x: 50, y: 50 }} density="compact" /></ol>);
    const li = container.querySelector<HTMLElement>("li")!;
    const top = -SEAT_COMPACT_PX.h / 2 + 2; // border 1 + padding 1
    let y = top;
    const rects: Record<string, Rect> = {};
    let meter: Rect | null = null;
    for (const el of [...li.children] as HTMLElement[]) {
      const abs = el.className.includes("absolute") || el.className.includes("sr-only") || el.hasAttribute("data-badges");
      const meterEl = el.matches("[role='meter']") ? el : el.querySelector<HTMLElement>("[role='meter']");
      if (meterEl !== null) {
        const h = px(meterEl.style.height);
        if (!el.className.includes("absolute")) { meter = { x0: -26, y0: y, x1: 26, y1: y + h }; y += h; }
        else { const t = px(el.style.top) - SEAT_COMPACT_PX.h / 2 + 1; meter = { x0: -26, y0: t, x1: 26, y1: t + h }; }
        continue;
      }
      if (abs) continue;
      const h = el.hasAttribute("data-seat-tile") ? SEAT_TILE_PX.compact : SEAT_COMPACT_LINES_PX.name;
      const key = el.hasAttribute("data-seat-tile") ? "tile" : (rects["name"] === undefined ? "name" : "score");
      rects[key] = { x0: -26, y0: y, x1: 26, y1: y + h };
      y += h;
    }
    const chips = chipRow();
    return { name: rects["name"]!, score: rects["score"]!, meter, chips };
  };

  test("a writing leader, host or late seat (meter present) and a non-writing one keep the chip row off the name, score and meter", () => {
    const cases: Array<[string, Partial<SeatModel>, "writing" | "submitting" | "lobby"]> = [
      ["writing host", { status: "writing", progress, isHost: true, leader: false }, "writing"],
      ["writing leader and host", { status: "writing", progress, isHost: true, leader: true }, "writing"],
      ["non-writing host", { status: "active", isHost: true, leader: true }, "lobby"],
      ["late joiner", { status: "writing", progress, sittingOut: true }, "writing"],
    ];
    for (const [label, o, base] of cases) {
      const p = plateOf(o, base);
      expect({ label, name: overlap(p.name, p.chips), score: overlap(p.score, p.chips) }).toEqual({ label, name: false, score: false });
      if (p.meter !== null) expect({ label, meter: overlap(p.meter, p.chips) }).toEqual({ label, meter: false });
      if (p.meter !== null) expect({ label, meterOnText: overlap(p.meter, p.name) || overlap(p.meter, p.score) }).toEqual({ label, meterOnText: false });
    }
    // The geometry applies at every N: the plate and its row are the same box at N 6 to 10.
    for (let n = 6; n <= 10; n++) expect(violations(chipRow(), n, 0, 360)).toEqual([]);
  });

  test("negative control: a meter left in the flow above the name pushes the score under the chip row", () => {
    const flowScoreBottom = -SEAT_COMPACT_PX.h / 2 + 2 + SEAT_TILE_PX.compact + 4 + 2 * SEAT_COMPACT_LINES_PX.name;
    expect(flowScoreBottom).toBeGreaterThan(chipRow().y0);
  });
});

describe("compact plate: the corner glyph sits inside MARKER_ZONE.tile", () => {
  const scale = (cls: string, re: RegExp): number => {
    const m = re.exec(cls);
    expect(m, `${re} in ${cls}`).not.toBeNull();
    return (m![1] === "-" ? -1 : 1) * Number(m![2]) * 4;
  };
  test("the rendered crown, check and cross glyph rect, from its classes on the tile, is inside the zone", () => {
    for (const [o, base] of [[{ isJudge: true }, "judging"], [{ status: "ready" }, "writing"], [{ status: "left", departure: { round: 1, withdrawn: false } }, "judging"]] as const) {
      const { container } = render(<ol><Seat seat={model({ leader: false, isHost: false, ...o })} base={base} at={{ x: 50, y: 50 }} density="compact" /></ol>);
      const glyph = container.querySelector<HTMLElement>("[data-seat-tile] [data-glyph]")!;
      const w = scale(glyph.className, /(?:^|\s)()w-(\d+)(?:\s|$)/);
      const h = scale(glyph.className, /(?:^|\s)()h-(\d+)(?:\s|$)/);
      const right = scale(glyph.className, /(?:^|\s)(-?)right-(\d+)(?:\s|$)/);
      const top = scale(glyph.className, /(?:^|\s)(-?)top-(\d+)(?:\s|$)/);
      const tile = { x0: -SEAT_TILE_PX.compact / 2, x1: SEAT_TILE_PX.compact / 2, y0: -SEAT_COMPACT_PX.h / 2 + 2 };
      const rect = { x0: tile.x1 - right - w, x1: tile.x1 - right, y0: tile.y0 + top, y1: tile.y0 + top + h };
      expect(inside(rect, MARKER_ZONE.tile)).toBe(true);
    }
  });
});
