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
 * Seat box in CSS px at the default root size, per orientation. Portrait is a tall narrow seat: the height is the sum of
 * `SEAT_LINES_PX.portrait` (border and padding, the badge column with room for judge, leader and host stacked because at 79 px
 * they cannot sit side by side, name, score, and a caption of up to three 13 px lines). Landscape is a wide short seat with the
 * avatar on the left and the badges in one row, so the table box can be short and the screen stays on the first viewport.
 */
export const SEAT_LINES_PX = {
  portrait: { chrome: 6, badges: 38, name: 16, score: 16, caption: 39, gaps: 4 },
  landscape: { chrome: 6, badges: 12, name: 16, score: 16, caption: 26, gaps: 3 },
} as const;
export const SEAT_PX = { portrait: { w: 92, h: 120 }, landscape: { w: 168, h: 80 } } as const;
/** The seat is at most this share of the box width, so the 12% and 88% side seats fit a 360 px phone and a narrow landscape. */
export const SEAT_FRACTION = { portrait: 0.22, landscape: 0.195 } as const;
const rem = (px: number) => `${px / 16}rem`;
/** The one place a seat's CSS size is written; `Seat` sets both as custom properties and the geometry test parses these. */
export const seatWidthCss = (o: Orientation): string => `min(${rem(SEAT_PX[o].w)}, ${SEAT_FRACTION[o] * 100}%)`;
export const seatHeightCss = (o: Orientation): string => rem(SEAT_PX[o].h);
/**
 * The table box: 390 px is the phone viewport, 360 px a narrow phone (both portrait, 40 rem tall); 896 px is the `max-w-4xl`
 * column of a 1280 px viewport (landscape, 18 rem tall). `TableScene` writes the heights as `h-[40rem] landscape:h-[18rem]`
 * and a test reads them back from the source.
 */
export const TABLE_BOX_PX = { portrait: { w: 390, h: 640 }, narrow: { w: 360, h: 640 }, landscape: { w: 896, h: 288 } } as const;
/**
 * What sits above the screen's first block at 1280x720: the connection row, the standings header and the banner
 * (`HEADER_BUDGET_PX`), then the screen's padding, title, round and judge lines and the green card (`SCREEN_FIRST_BLOCK_PX`).
 * A test keeps the landscape table plus these inside the viewport, so the green card cannot be pushed off the first screen.
 */
export const HEADER_BUDGET_PX = 160;
export const SCREEN_FIRST_BLOCK_PX = 220;
export const LANDSCAPE_VIEWPORT_H = 720;
