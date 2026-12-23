// The compact plate's talk bubble placement (#203, LLD 7 section 7.1a). Pure and kept out of `slots.ts` so the entry chunk does not carry it:
// only the lazy `TalkBubbles` (through the `Sheets` chunk) imports it.
import { POOL_CARD_PX } from "./box";
import { DECK_BOX_PX, DECK_GAP_PX, DECK_SHIFT_PX, GREEN_AREA_PX, GREEN_TOP, layoutFor, POOL_TOP, POOL_WIDTH, SEAT_COMPACT_PX } from "./slots";

/** The compact plate's visible talk bubble (#203): one line of the raw emote text, 64 by 16 px (the longest emote, "Good luck", is about 46 px at 10 px type). */
export const BUBBLE_PX = { w: 64, h: 16 } as const;
export type Rect = { x0: number; y0: number; x1: number; y1: number };
/**
 * Rects in px from a compact plate's centre that the bubble must keep clear of, kept for the visible markers: the tile's top-right corner (the crown, cross and check) and the plate's bottom edge (the leader, host and
 * late-joiner chip row, #219), each reaching 4 px past the plate.
 */
export const MARKER_ZONE = { tile: { x0: 12, y0: -36, x1: 30, y1: -18 }, bottom: { x0: -28, y0: 26, x1: 28, y1: 36 } } as const satisfies Record<string, Rect>;
/** `outward` is radially away from the table centre, `inward` the flip where outward would leave the box, `nudged` a nearest clear spot where neither fits. */
export type BubbleKind = "outward" | "inward" | "nudged";
export type BubbleSpot = { dx: number; dy: number; kind: BubbleKind };
const BUBBLE_SIDE = 360;
const BUBBLE_REACH = { x: SEAT_COMPACT_PX.w / 2 + BUBBLE_PX.w, y: SEAT_COMPACT_PX.h / 2 + BUBBLE_PX.h + 16 };
const touches = (a: Rect, b: Rect) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
const aroundPoint = (cx: number, cy: number, w: number, h: number): Rect => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
const bubbleCache = new Map<string, readonly BubbleSpot[]>();
/**
 * Where each slot's talk bubble sits, as px offsets from the plate's centre to the bubble's centre (#203). Pure, and the same for
 * every viewer's talking set: it is worked out as if every seat were talking, on the 360 px box (the smallest, where the plates are
 * closest). Plate centres, marker zones and the box edges scale away from each other as the box grows, so a spot that is clear at 360
 * stays clear to 480 (`slots.test.ts` B1 checks every size). In slot order each bubble takes the first clear spot: radially outward
 * from the table centre, then the inward flip, then the nearest clear spot (a nudge, listed in LLD 7 section 7.1a).
 */
export function bubblePlacement(n: number, viewerSlot: number): readonly BubbleSpot[] {
  const key = `${n}:${viewerSlot}`;
  const cached = bubbleCache.get(key);
  if (cached !== undefined) return cached;
  const centres = layoutFor(n, viewerSlot).map((p) => ({ x: (p.x / 100) * BUBBLE_SIDE, y: (p.y / 100) * BUBBLE_SIDE }));
  // The felt's green card, the pool strip and the face-down deck: the bubble keeps clear of them too. The pool is a row of
  // `POOL_CARD_PX` cards `POOL_WIDTH` wide, and its width grows with the box, so it is taken at the 360 px box and checked wider by `slots.test.ts` B1.
  const felt: Rect[] = [
    aroundPoint(BUBBLE_SIDE / 2, GREEN_TOP.compact * BUBBLE_SIDE, GREEN_AREA_PX.w, GREEN_AREA_PX.h),
    aroundPoint(BUBBLE_SIDE / 2, POOL_TOP.compact * BUBBLE_SIDE, POOL_WIDTH.compact * BUBBLE_SIDE, POOL_CARD_PX),
    // #231: the face-down deck beside the compact green card.
    aroundPoint(BUBBLE_SIDE / 2 + GREEN_AREA_PX.w / 2 + DECK_GAP_PX + DECK_BOX_PX.w / 2, GREEN_TOP.compact * BUBBLE_SIDE + DECK_SHIFT_PX.compact, DECK_BOX_PX.w, DECK_BOX_PX.h),
  ];
  const obstacles: Rect[] = [...felt, ...centres.flatMap((c) => [
    aroundPoint(c.x, c.y, SEAT_COMPACT_PX.w, SEAT_COMPACT_PX.h),
    ...[MARKER_ZONE.tile, MARKER_ZONE.bottom].map((z) => ({ x0: z.x0 + c.x, y0: z.y0 + c.y, x1: z.x1 + c.x, y1: z.y1 + c.y })),
  ])];
  const spots: BubbleSpot[] = [];
  for (const c of centres) {
    const clear = (dx: number, dy: number): boolean => {
      const r = aroundPoint(c.x + dx, c.y + dy, BUBBLE_PX.w, BUBBLE_PX.h);
      return r.x0 >= 0 && r.y0 >= 0 && r.x1 <= BUBBLE_SIDE && r.y1 <= BUBBLE_SIDE && !obstacles.some((o) => touches(r, o));
    };
    const [ux, uy] = [c.x - BUBBLE_SIDE / 2, c.y - BUBBLE_SIDE / 2];
    const len = Math.hypot(ux, uy) || 1;
    let spot: BubbleSpot | null = null;
    for (const [kind, sign] of [["outward", 1], ["inward", -1]] as const) {
      for (let t = 0; t <= 80 && spot === null; t++) {
        const [dx, dy] = [Math.round((sign * ux * t) / len), Math.round((sign * uy * t) / len)];
        if (Math.abs(dx) <= BUBBLE_REACH.x && Math.abs(dy) <= BUBBLE_REACH.y && clear(dx, dy)) spot = { dx, dy, kind };
      }
    }
    if (spot === null) {
      const grid: Array<[number, number]> = [];
      for (let dx = -BUBBLE_REACH.x; dx <= BUBBLE_REACH.x; dx++) for (let dy = -BUBBLE_REACH.y; dy <= BUBBLE_REACH.y; dy++) grid.push([dx, dy]);
      grid.sort((a, b) => a[0] ** 2 + a[1] ** 2 - (b[0] ** 2 + b[1] ** 2) || a[0] - b[0] || a[1] - b[1]);
      const found = grid.find(([dx, dy]) => clear(dx, dy));
      if (found === undefined) throw new Error(`no clear bubble spot for N=${n}, viewer ${viewerSlot}`);
      spot = { dx: found[0], dy: found[1], kind: "nudged" };
    }
    spots.push(spot);
    obstacles.push(aroundPoint(c.x + spot.dx, c.y + spot.dy, BUBBLE_PX.w, BUBBLE_PX.h));
  }
  bubbleCache.set(key, spots);
  return spots;
}
