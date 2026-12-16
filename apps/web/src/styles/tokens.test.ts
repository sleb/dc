import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// A4 (#166; WC12, LLD 7 section 9.1 and 7.1a): every pair the table draws meets WCAG 2.1 contrast, in both schemes: the
// seat, its badges, the compact plate's text, glyphs, outline and ring, the green and pool cards, and the paused outline.
// The values come from the real stylesheet, so a token changed without rechecking its pairs fails here. The felt and its
// edge are decorative (`aria-hidden`, pinned by TableScene tests) so 1.4.11 does not apply to them (recorded deviation);
// `sprite.test.ts` keeps the system-dark-equals-explicit-dark equality.
const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");

const declarations = (block: string): Map<string, string> => {
  const map = new Map<string, string>();
  for (const match of block.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)) map.set(match[1]!, match[2]!);
  return map;
};

function blockAfter(source: string, marker: string): string {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`missing ${marker}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(source.indexOf("{", start) + 1, i);
  }
  throw new Error(`unclosed ${marker}`);
}

const light = declarations(blockAfter(css, "@theme"));
// The explicit dark block only: `sprite.test.ts` owns the system-dark-equals-explicit-dark equality (one parser, not two).
const explicitDark = declarations(blockAfter(css, ':root[data-theme="dark"]'));
const dark = new Map([...light, ...explicitDark]);

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** `fg` painted at `alpha` over `bg` (the pause dim), as the browser composites it. */
const over = (fg: string, bg: string, alpha: number): string =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
const token = (scheme: Map<string, string>, name: string): string => {
  const value = scheme.get(name);
  if (!value) throw new Error(`token ${name} is not in the stylesheet`);
  return value;
};

/** Text: 4.5:1. Seat text (`fg`, `muted`), badges and captions, the cards and the error line. */
const TEXT_PAIRS = [
  ["fg", "bg"], ["muted", "bg"], ["danger", "bg"],
  ["fg", "seat"], ["muted", "seat"], ["card-red-text", "card-red"], ["card-green-text", "card-green"],
] as const;
/** Non-text: 3:1. Focus, the viewer ring, the judge ring, glyphs and the played outline (`fg`), badge borders (`muted`). */
const UI_PAIRS = [
  ["focus", "bg"], ["focus", "seat"], ["fg", "seat"], ["muted", "seat"],
  ["card-red-text", "card-red"], ["card-green-text", "card-green"],
  ["tile-frame", "tile"], ["tile-frame", "seat"],
] as const;

describe("token contrast (A4, LLD 7 sections 9.1 and 7.1a)", () => {
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    for (const [fg, bg] of TEXT_PAIRS) {
      test(`${scheme}: ${fg} on ${bg} meets 4.5:1`, () => {
        expect(contrast(token(tokens, fg), token(tokens, bg))).toBeGreaterThanOrEqual(4.5);
      });
    }
    for (const [a, b] of UI_PAIRS) {
      test(`${scheme}: ${a} against ${b} meets 3:1`, () => {
        expect(contrast(token(tokens, a), token(tokens, b))).toBeGreaterThanOrEqual(3);
      });
    }

  // #196 review: the full-seat viewer/judge ring sits over the green felt, so its scheme-aware light-dark colours must meet
  // 3:1 against both the felt backdrop and the tile surface in light and dark.
  const ringRule = (cls: string): { light: string; dark: string } => {
    for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = block[1]!.trim();
      if (!selector.includes(`.${cls}::after`)) continue;
      if (cls === "ring-j" && selector !== ".ring-j::after") continue;
      const colours = /box-shadow:\s*inset 0 0 0 2px light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/i.exec(block[2]!);
      if (colours !== null) return { light: colours[1]!, dark: colours[2]! };
    }
    throw new Error(`missing ${cls} ring colours`);
  };
  for (const cls of ["ring-v", "ring-j"]) {
    test(`${cls} ring meets 3:1 against the felt and tile in light and dark`, () => {
      const ring = ringRule(cls);
      for (const [scheme, value] of [["light", ring.light], ["dark", ring.dark]] as const) {
        const tokens = scheme === "light" ? light : dark;
        for (const bg of ["felt", "tile"]) expect(contrast(value, token(tokens, bg)), `${cls} ${scheme} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
    // The pause dims only the decorative felt surface, the avatars and the played outline. The outline is the one dimmed
    // state signal, so its 50% composite must still read at 3:1. Text never dims (A7 walks the scene, the felt's green card
    // and the pool included), so there is no text composite to compute here: the undimmed pairs above are the proof.
    test(`${scheme}: the paused played outline still meets 3:1`, () => {
      const seat = token(tokens, "seat");
      expect(contrast(over(token(tokens, "fg"), seat, 0.5), seat)).toBeGreaterThanOrEqual(3);
    });
  }
});
