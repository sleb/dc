/**
 * #226: the live round result frame (LLD 7 section 7.1a, Scene result). One pure layout model in CSS px drives `Pool.tsx`
 * and the geometry tests: a gold-framed, tilted, lifted winning card wrapping the calibrated 80-code-point text, a paired
 * green mini card beside it, an owner caption under the pair (the 24-code-point name worst case wraps to two lines at the
 * conservative 1.0em mono advance) and seven 6 px sparkles around the card on the winwrap percentages. The result group is
 * centred on the box's x axis at RESULT_TOP and proven inside the table box and clear of every seat for N 3 to 10, every
 * viewer slot and every TABLE_BOX_PX width (plus the 390 px square) by `slots.test.ts`.
 */
import type { Density } from "./slots";
export type ResultSparkleColour = "gold" | "red" | "green" | "blue";
export type ResultSparkle = { colour: ResultSparkleColour; leftPct: number; topPct: number };
export type ResultLayout = {
  card: { w: number; h: number; framePx: number; padPx: number; fontPx: number; leadingPx: number; tiltDeg: number; liftPx: number; shadowPx: number };
  green: { w: number; h: number; fontPx: number; leadingPx: number; padPx: number };
  gapPx: number;
  caption: { fontPx: number; leadingPx: number; borderPx: number; padXPx: number; gapPx: number };
  sparklePx: number;
  sparkles: readonly ResultSparkle[];
};
export const RESULT_SPARKLES: readonly ResultSparkle[] = [
  { colour: "gold", leftPct: 6, topPct: 10 },
  { colour: "red", leftPct: 92, topPct: 8 },
  { colour: "green", leftPct: 12, topPct: 68 },
  { colour: "gold", leftPct: 86, topPct: 64 },
  { colour: "blue", leftPct: 48, topPct: 4 },
  { colour: "red", leftPct: 70, topPct: 8 },
  { colour: "gold", leftPct: 26, topPct: 6 },
];
export const RESULT_LAYOUT: Record<Density, ResultLayout> = {
  full: {
    card: { w: 124, h: 64, framePx: 3, padPx: 1, fontPx: 6.5, leadingPx: 7, tiltDeg: -3, liftPx: 2, shadowPx: 3 },
    green: { w: 40, h: 56, fontPx: 8, leadingPx: 10, padPx: 3 },
    gapPx: 4,
    caption: { fontPx: 7, leadingPx: 8, borderPx: 2, padXPx: 4, gapPx: 2 },
    sparklePx: 6,
    sparkles: RESULT_SPARKLES,
  },
  compact: {
    card: { w: 112, h: 72, framePx: 3, padPx: 1, fontPx: 6.5, leadingPx: 7, tiltDeg: -3, liftPx: 4, shadowPx: 3 },
    green: { w: 44, h: 64, fontPx: 8, leadingPx: 10, padPx: 4 },
    gapPx: 4,
    caption: { fontPx: 7, leadingPx: 8, borderPx: 2, padXPx: 4, gapPx: 2 },
    sparklePx: 6,
    sparkles: RESULT_SPARKLES,
  },
};
