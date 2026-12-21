// Slots and layout of the table (LLD 7 section 7.1a, Slots). Pure: a function of the current view's `players[]` and the
// viewer, so a live client and a reloaded one agree. No React, no view type: the callers pass the four public fields.
export type SlotPlayer = {
  id: string;
  joinOrder: number;
  status: string;
  departure: { round: number | null; withdrawn: boolean } | null;
};
export type Point = { x: number; y: number };

/** The table has ten slots; the join cap (ROOM_FULL at 10 seated) is what makes a later entry's holder exist. */
export const MAX_SEATS = 10;

const departed = (p: SlotPlayer) => p.departure !== null || p.status === "left" || p.status === "removed";
const departedRound = (p: SlotPlayer) => p.departure?.round ?? 0;

/**
 * The first 10 entries by `joinOrder` take slots 0 to 9. Each later entry takes the slot of the departed holder with the
 * lowest `departure.round` (null counts as 0; tie: lowest `joinOrder`) among holders not already displaced, and that holder
 * is displaced. `n` is the number of occupied slots, so slots 0 to n-1 are exactly the occupied ones.
 */
export function assignSlots(players: readonly SlotPlayer[]): { slotOf: Map<string, number>; displaced: Set<string>; n: number } {
  const ordered = [...players].sort((a, b) => a.joinOrder - b.joinOrder);
  const slotOf = new Map<string, number>();
  const displaced = new Set<string>();
  const holders: SlotPlayer[] = [];
  ordered.slice(0, MAX_SEATS).forEach((p, slot) => (slotOf.set(p.id, slot), holders.push(p)));
  for (const joiner of ordered.slice(MAX_SEATS)) {
    const victim = holders
      .filter((h) => departed(h) && !displaced.has(h.id))
      .sort((a, b) => departedRound(a) - departedRound(b) || a.joinOrder - b.joinOrder)[0];
    if (victim === undefined) {
      displaced.add(joiner.id); // unreachable under the join cap; never draw a seat that has no slot
      continue;
    }
    slotOf.set(joiner.id, slotOf.get(victim.id)!);
    slotOf.delete(victim.id);
    displaced.add(victim.id);
    holders.push(joiner);
  }
  return { slotOf, displaced, n: Math.min(ordered.length, MAX_SEATS) };
}

const pts = (...list: Array<[number, number]>): Point[] => list.map(([x, y]) => ({ x, y }));

/** From this many seats up the table draws the compact plate, not the full seat (#179): six full seats do not fit a 360 px square box. */
export const COMPACT_FROM = 6;
export type Density = "full" | "compact";
export const densityFor = (n: number): Density => (n >= COMPACT_FROM ? "compact" : "full");

/**
 * Clockwise from the viewer: list position 0 is the viewer's, at the maximum y of its list. The box is square. N 1 to 5 use
 * full seats (120 px tall), so the viewer's centre is at 83% at most (60 px of 360 px is 16.7%); 3 to 5 are hand-placed, 5 on
 * an ellipse of radius 40 by 33. N 6 to 10 use compact plates on a circle of radius 40%.
 */
export function seatPositions(n: number): Point[] {
  const count = Math.max(1, Math.min(MAX_SEATS, n));
  if (count === 1) return pts([50, 83]);
  if (count === 2) return pts([50, 83], [50, 17]);
  if (count === 3) return pts([50, 83], [15, 30], [85, 30]);
  if (count === 4) return pts([50, 83], [13, 50], [50, 17], [87, 50]);
  const [rx, ry] = count === 5 ? [40, 33] : [40, 40];
  return Array.from({ length: count }, (_, k) => ({
    x: Math.round(50 - rx * Math.sin((2 * Math.PI * k) / count)),
    y: Math.round(50 + ry * Math.cos((2 * Math.PI * k) / count)),
  }));
}

/** The position of every slot: slot s sits at list position (s - viewerSlot) mod N, so the viewer is at the bottom. */
export function layoutFor(n: number, viewerSlot: number): Point[] {
  const list = seatPositions(n);
  return list.map((_, s) => list[(((s - viewerSlot) % list.length) + list.length) % list.length]!);
}

/** The viewer's slot; a spectator, an unseated host and a displaced viewer use 0. */
export function viewerSlotOf(view: { audience: string; players?: readonly SlotPlayer[]; you?: { playerId: string } }): number {
  if (view.audience !== "player" || view.players === undefined || view.you === undefined) return 0;
  return assignSlots(view.players).slotOf.get(view.you.playerId) ?? 0;
}

/**
 * Seat box in CSS px at the default root size (#196). The full seat is a transparent 80 by 120 stack: a 40 px framed avatar
 * tile, a 16 px name/score plate, a caption slot that is 28 px alone (2-line 10/12 px bubble with 4 px padding; #230) and
 * 36 px with the 8 px meter slot (2 gap + 6 meter), and a 25 px badge area (two 12 px chip rows and a 1 px gap), with three
 * 1 px gaps between the four blocks; the sum with the meter is 120. A caption of up to two lines wraps every shipped
 * full-seat phrase at the narrowest seat.
 */
export const SEAT_LINES_PX = { chrome: 0, caption: 36, tile: 40, plate: 16, badges: 25, gaps: 3 } as const;
/** The writing meter (#160) sits inside the caption slot under at most two caption lines: 24 + 4 + 2 gap + 6 meter = 36. */
export const METER_PX = { h: 6, gap: 2 } as const;
export const SEAT_PX = { w: 80, h: 120 } as const;
/** The tile-size interface (#196, #212): the full seat's 40 px framed tile and the compact plate's 32 px tile. */
export const SEAT_TILE_PX = { full: 40, compact: 32 } as const;
/** The compact plate (#179): a 32 px tile, name, score pill. 64 px is the ceiling at N=10 on a 360 px box (adjacent plates are 52 px apart across, 72 px down). */
export const SEAT_COMPACT_PX = { w: 56, h: 64 } as const;
export const SEAT_COMPACT_LINES_PX = { chrome: 4, tile: 32, name: 12, score: 12, meter: 4 } as const;
/** The full seat is `min(SEAT_PX.w, SEAT_FRACTION of the table box)` wide, so the 12% and 88% side seats fit a 360 px phone. */
export const SEAT_FRACTION = 0.22;
const rem = (px: number) => `${px / 16}rem`;
/** The one place a seat's CSS size is written; `Seat` uses these and the geometry test parses them. */
export const seatWidthCss = (density: Density = "full"): string => (density === "compact" ? rem(SEAT_COMPACT_PX.w) : `min(${rem(SEAT_PX.w)}, ${SEAT_FRACTION * 100}%)`);
export const seatHeightCss = (density: Density = "full"): string => rem(density === "compact" ? SEAT_COMPACT_PX.h : SEAT_PX.h);
/**
 * The table box is square (#179, #195), `min(100%, clamp(22.5rem, 100% - 2rem, 30rem))`: floor 360 px, cap 480 px, 16 px
 * preferred side gutters (so 390 px gives a 360 px box with 15 px gutters; 360 px floors at 360 with no gutter). `phone` and
 * `narrow` are portrait phones (390 and 360 px wide), `tablet` a 768 px portrait viewport capped at 480, and `column` the
 * 22.5 rem (360 px) table column beside the screen at 1280x720 (`TableScene`). One set of lists serves every box: a column
 * of this width reuses the proven 360 px geometry, and a 360 px square table sits above the 720 px viewport's fold with the
 * header (see `MEASURED_1280x720`). Every table cell takes the `.tbl` rule's top margin, `TABLE_CLEARANCE_PX` (CSS
 * `--table-clearance`, #224), so the felt's rim and the top seat clear the header cell; a landscape column sizes against it
 * rather than adding a second margin.
 */
export const TABLE_BOX_CELL = "tbl col-start-1 row-start-3 justify-self-center landscape:col-start-2";
/** The same cell under the screen (#201): on the judging screens the plays come first in portrait; landscape keeps the table column. */
export const TABLE_BOX_CELL_BELOW = "tbl col-start-1 row-start-4 justify-self-center landscape:col-start-2 landscape:row-start-3";
/** The felt's outward rim and outline reach this far beyond the table box (`[data-felt-surface]` box-shadow, pinned by `clearance.test.ts`). */
export const TABLE_RIM_PX = 6;
/** The gap between the header cell and the table box: the rim plus a 6 px visible gap (`--table-clearance` on `.tbl`, pinned by `clearance.test.ts`). */
export const TABLE_CLEARANCE_PX = 12;
export const TABLE_BOX_PX = { phone: { w: 360, h: 360 }, narrow: { w: 360, h: 360 }, tablet: { w: 480, h: 480 }, column: { w: 360, h: 360 } } as const;
/**
 * The green card on the felt (#163): a mini card centred in the table box. At compact density (N 6 to 10) no seat of any viewer
 * slot touches it at box widths 360 to 480 (`slots.test.ts`, MO16). At full density (N 3 to 5) 6.9 shrank it to 56 by 68 px and
 * raised it to 44% so the pool below it clears the viewer seat (G6).
 */
export const GREEN_AREA_PX = { w: 80, h: 112 } as const;
export const GREEN_AREA_FULL_PX = { w: 56, h: 68 } as const;
/**
 * The felt green card's corner radii (#190): one proportional rule from the card's own width, rounded to whole px (top 14%,
 * bottom 7%). Full 56 px -> 8/4 px; compact 80 px -> 11/6 px. `TableScene` applies it inline as a border-radius shorthand and the green-flip overlay in `motion/stage.ts` derives the same radii from the measured green box width, so the 400 ms flip never shows the old fixed 26 px top,
 * unlike the `Card` pill (26 px top, 12 px bottom), which ResultScene's winning green card keeps; the round screens' accessible copy is the one-line green line (#205).
 */
export const feltGreenRadius = (width: number) => ({ top: Math.round(width * 0.14), bottom: Math.round(width * 0.07) });
export const FELT_GREEN_RADIUS = {
  full: feltGreenRadius(GREEN_AREA_FULL_PX.w),
  compact: feltGreenRadius(GREEN_AREA_PX.w),
} as const;
/**
 * The shared shrink-to-longest-word rule (#225): the largest whole px size from `max` down to `min` at which the longest unbreakable
 * segment (a word, or a hyphenated half counting its hyphen) fits, where `k` is the content width over the glyph advance in em
 * (the hand card's 120 px at 0.6 em is 200). `hyphens:auto` and `overflow-wrap:anywhere` only act for a word that still does not fit at `min`.
 */
export const fitFontPx = (text: string, k: number, max: number, min: number): number =>
  Math.max(min, Math.min(max, (k / Math.max(...text.split(/[ -]/).map((w) => w.length + 1))) | 0));
/** The felt green phrase's size in px: 11 shrunk to an 8 px floor to fit the card's padded content width of 52 (full) or 64 (compact) px at 0.5 em a glyph. */
export const feltGreenFontPx = (text: string, density: Density): number => fitFontPx(text, density === "full" ? 104 : 128, 11, 8);
/** The green area's centre as a fraction of the box height, and the pool's, by density (6.9's G6). */
export const GREEN_TOP = { full: 0.44, compact: 0.5 } as const;
export const POOL_TOP = { full: 0.59, compact: 0.68 } as const;
/** The pool's width as a fraction of the box; full density stays between the side seats (G6). */
export const POOL_WIDTH = { full: 0.46, compact: 0.72 } as const;
/** A pool card's height (`h-9`), used by G6's arithmetic. */
export const POOL_CARD_PX = 36;
/**
 * Measured, not estimated (#179; re-measured for #205 on the M6 branch with the talk trigger in the header, #204; corrected
 * for #229): Chromium through the real app at the result screen of a non-host seat, reading `getBoundingClientRect` of the
 * scene header, the table, the screen's green line (`[data-green-line]`) and the #115 result toast. `header` is the table's
 * top: the 44 px standings header (strip and talk trigger); the status row is empty at a live connection, and the #229
 * offline-ready note is a fixed overlay outside flow, so neither adds height. At 1280x720 the green line sits 116 px below
 * it (title, judge line and gaps first) and is one 24 px line (160 to 184); the 360 px square table column runs 44 to 404 px.
 * The result toast (with a round doc) is 214 px tall and rides above the 192 px confirm bar (inset 208 px), so its top is
 * 298 px from the viewport top: the green line ends 114 px above it.
 * At 390x844 the table is 360 px square with 15 px gutters (#195; 44 to 404), so the green line is at 520 to 544 and the
 * toast 494 to 708 above the 136 px sticky confirm region (dock plus Play, inset 136, #237): at scroll 0 the toast covers the
 * whole line. The invariant is that the line can be scrolled clear: scrolled to the top of the viewport it is 0 to 24 px, above
 * the toast (#179, #206).
 */
export const MEASURED_1280x720 = { header: 88, lineOffset: 56, lineH: 24, toastTop: 298, viewportH: 720 } as const;
/** The same 390x844 measurement: table top 44 px, the screen's green line in page coordinates, the fixed toast in viewport coordinates, and the toast's inset from the viewport bottom (the 136 px sticky confirm region, dock plus Play, #237). */
export const MEASURED_390x844 = { header: 88, lineTop: 504, lineBottom: 528, toastTop: 494, toastBottom: 708, toastInset: 136, viewportH: 844 } as const;
