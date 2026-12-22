/**
 * #226: the live round result frame (LLD 7 section 7.1a, Scene result). One pure layout model in CSS px drives
 * `ResultFrame.tsx` (in the lazy Sheets chunk) and the geometry tests: a gold-framed, tilted, lifted winning card, a paired
 * green mini card with a fitted font, an owner caption under the pair (the 24-code-point name worst case wraps to two lines
 * at the conservative 1.0em mono advance) and seven 6 px sparkles around the rotated card box (shared offsets in this module).
 * The group is centred on the box's x axis at RESULT_TOP and proven inside the table box with at least 2 px clearance from
 * every seat (hard shadow included) for N 3 to 10, every viewer slot and every TABLE_BOX_PX width plus the 390 px square.
 *
 * Sparkle deviation (review 5012495931): the mock `.conf` puts its top row above the card (-12/-6/-4%) and its left gold at
 * 2%; the shipped top row sits at 4/8/6% inside the card box (and gold at 6%) so the sparkles stay within the group/card box
 * and the 2 px seat/box clearances hold at N=3 to 10 on 360 px. The positions stay in one shared table so reduced motion
 * and the animated burst land on the same pixels.
 */
import type { Density } from "./slots";

/** #190: proportional felt green radii (top 14%, bottom 7%, whole px), shared by the lazy ResultFrame and stage. */
export const feltGreenRadius = (width: number) => ({ top: Math.round(width * 0.14), bottom: Math.round(width * 0.07) });
/** #226: the seven result sparkle offsets as percentages of the measured rotated card box, shared by the static reduced-motion frame and the animated burst. */
export type ResultSparkleColour = "gold" | "red" | "green" | "blue";
export type ResultSparkle = { colour: ResultSparkleColour; leftPct: number; topPct: number };
export const RESULT_SPARKLES: readonly ResultSparkle[] = [
  { colour: "gold", leftPct: 6, topPct: 10 },
  { colour: "red", leftPct: 92, topPct: 8 },
  { colour: "green", leftPct: 12, topPct: 68 },
  { colour: "gold", leftPct: 86, topPct: 64 },
  { colour: "blue", leftPct: 48, topPct: 4 },
  { colour: "red", leftPct: 70, topPct: 8 },
  { colour: "gold", leftPct: 26, topPct: 6 },
];
export type ResultLayout = {
  card: { w: number; h: number; framePx: number; padPx: number; fontPx: number; leadingPx: number; tiltDeg: number; liftPx: number; shadowPx: number };
  green: { w: number; h: number; minFontPx: number; maxFontPx: number; padPx: number };
  gapPx: number;
  caption: { fontPx: number; leadingPx: number; borderPx: number; padXPx: number; gapPx: number };
  sparklePx: number;
  sparkles: readonly ResultSparkle[];
};
export const RESULT_LAYOUT: Record<Density, ResultLayout> = {
  full: {
    card: { w: 116, h: 64, framePx: 3, padPx: 1, fontPx: 6, leadingPx: 7, tiltDeg: -3, liftPx: 2, shadowPx: 3 },
    green: { w: 44, h: 80, minFontPx: 4, maxFontPx: 10, padPx: 3 },
    gapPx: 3,
    caption: { fontPx: 7, leadingPx: 7, borderPx: 2, padXPx: 4, gapPx: 2 },
    sparklePx: 6,
    sparkles: RESULT_SPARKLES,
  },
  compact: {
    card: { w: 104, h: 72, framePx: 3, padPx: 1, fontPx: 6, leadingPx: 7, tiltDeg: -3, liftPx: 4, shadowPx: 3 },
    green: { w: 40, h: 80, minFontPx: 4, maxFontPx: 10, padPx: 3 },
    gapPx: 3,
    caption: { fontPx: 7, leadingPx: 7, borderPx: 2, padXPx: 4, gapPx: 2 },
    sparklePx: 6,
    sparkles: RESULT_SPARKLES,
  },
};
/** #226: worst-case seat result bubble box (48 by 14 px, visual top 2 px below the seat box top; CSS top-1 + 2 px outline, 10 px text, max 48 px wide). */
export const SEAT_BUBBLE_PX = { w: 48, h: 14, top: 2 } as const;
/** Largest font size (whole px) from maxFontPx down to minFontPx at which the green text's code points fit the paired green box at 1.4em advance and font+1 leading. */
export function resultGreenFontPx(text: string, density: Density): number {
  const g = RESULT_LAYOUT[density].green;
  const innerW = g.w - 2 * g.padPx;
  const innerH = g.h - 2 * g.padPx;
  const count = [...text].length;
  for (let font = g.maxFontPx; font >= g.minFontPx; font--) {
    const perLine = Math.floor(innerW / (font * 1.4));
    const lines = Math.floor(innerH / (font + 1));
    if (perLine * lines >= count) return font;
  }
  return g.minFontPx;
}
