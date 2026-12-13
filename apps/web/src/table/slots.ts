// Slots and layout of the table (LLD 7 section 7.1a, Slots). Pure: a function of the current view's `players[]` and the
// viewer, so a live client and a reloaded one agree. No React, no view type: the callers pass the four public fields.
export type Orientation = "portrait" | "landscape";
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
const TEN: Record<Orientation, Point[]> = {
  landscape: pts([50, 84], [30, 84], [10, 84], [10, 16], [30, 16], [50, 16], [70, 16], [90, 16], [90, 84], [70, 84]),
  portrait: pts([14, 88], [14, 69], [14, 50], [14, 31], [14, 12], [86, 12], [86, 31], [86, 50], [86, 69], [86, 88]),
};

/** Clockwise from the viewer: list position 0 is the viewer's, at the maximum y of its list. */
export function seatPositions(n: number, orientation: Orientation): Point[] {
  const count = Math.max(1, Math.min(MAX_SEATS, n));
  if (count === 1) return pts([50, 86]);
  if (count === 2) return pts([50, 86], [50, 14]);
  if (count === 3) return pts([50, 86], [14, 30], [86, 30]);
  if (count === 4) return pts([50, 86], [12, 50], [50, 14], [88, 50]);
  if (count <= 6) {
    return Array.from({ length: count }, (_, k) => ({
      x: Math.round(50 - 38 * Math.sin((2 * Math.PI * k) / count)),
      y: Math.round(50 + 36 * Math.cos((2 * Math.PI * k) / count)),
    }));
  }
  return Array.from({ length: count }, (_, k) => TEN[orientation][Math.floor((MAX_SEATS * k) / count)]!);
}

/** The position of every slot: slot s sits at list position (s - viewerSlot) mod N, so the viewer is at the bottom. */
export function layoutFor(n: number, orientation: Orientation, viewerSlot: number): Point[] {
  const list = seatPositions(n, orientation);
  return list.map((_, s) => list[(((s - viewerSlot) % list.length) + list.length) % list.length]!);
}

/** The viewer's slot; a spectator, an unseated host and a displaced viewer use 0. */
export function viewerSlotOf(view: { audience: string; players?: readonly SlotPlayer[]; you?: { playerId: string } }): number {
  if (view.audience !== "player" || view.players === undefined || view.you === undefined) return 0;
  return assignSlots(view.players).slotOf.get(view.you.playerId) ?? 0;
}

/**
 * Seat box in CSS px at the default root size. The height is the sum of `SEAT_LINES_PX`: the border and padding, the badge
 * column (room for the judge, leader and host badges stacked, as at 79 px they cannot sit side by side), the name, the score
 * and a caption of up to three 13 px lines ("Removed, card withdrawn" wraps to three at the narrowest seat).
 */
export const SEAT_LINES_PX = { chrome: 6, badges: 38, name: 16, score: 16, caption: 39, gaps: 4 } as const;
/** The writing meter (#160) sits inside the caption slot under at most two caption lines: 26 + 6 + 2 fits the 39 px slot. */
export const METER_PX = { h: 6, gap: 2 } as const;
export const SEAT_PX = { w: 92, h: 120 } as const;
/** The seat is `min(SEAT_PX.w, SEAT_FRACTION of the table box)` wide, so the 12% and 88% side seats fit a 360 px phone. */
export const SEAT_FRACTION = 0.22;
const rem = (px: number) => `${px / 16}rem`;
/** The one place the seat's CSS size is written; `Seat` uses these and the geometry test parses `seatWidthCss`. */
export const seatWidthCss = (): string => `min(${rem(SEAT_PX.w)}, ${SEAT_FRACTION * 100}%)`;
export const seatHeightCss = (): string => rem(SEAT_PX.h);
/**
 * The table box, 40 rem tall. `phone` and `narrow` are portrait phones (390 and 360 px wide), `tablet` a 768 px portrait
 * viewport, and `column` the 22.5 rem (360 px) table column beside the screen in landscape (`TableScene`). Seats always use
 * the portrait lists: the wide landscape lists need a 290 px tall box that cannot sit above the screen at 1280x720 (see
 * `MEASURED_1280x720`), and a column of this width reuses the proven 360 px geometry.
 */
export const TABLE_BOX_PX = { phone: { w: 390, h: 640 }, narrow: { w: 360, h: 640 }, tablet: { w: 768, h: 640 }, column: { w: 360, h: 640 } } as const;
/**
 * The green card on the felt (#163): a mini card centred in the table box. No seat of any N from 3 to 10 and any viewer slot touches
 * it at box widths 360 to 768 (`slots.test.ts`, MO16): the side columns end at 12% and 88%, the top and bottom seats of 3 to 6 sit
 * 30 px or more away vertically.
 */
export const GREEN_AREA_PX = { w: 80, h: 112 } as const;
/**
 * Measured, not estimated: Chromium 1280x720 and the real `GameBody` and `TableScene` with `tableView({ n: 4 })` fixtures
 * (a throwaway Vite harness over the fake game deps, not committed), reading `getBoundingClientRect` of the standings header,
 * the screen's green card and the #115 result toast. Header 68 px; the green card sits 104 px below the screen's top and is
 * 88 px tall; the result toast (with a round doc) is 214 px tall, its top 422 px from the viewport top. Before this layout the
 * table sat above the screen (screen top 372, green card 476 to 564, overlapping the toast); with the table beside the screen
 * the screen starts under the header (green card 172 to 260).
 */
export const MEASURED_1280x720 = { header: 68, greenOffset: 104, greenH: 88, toastTop: 422, viewportH: 720 } as const;
