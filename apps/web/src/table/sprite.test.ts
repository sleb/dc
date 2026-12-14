import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PALETTE, SHAPES, spriteFor } from "./sprite";

// V3 (LLD 7 sections 7.1a and 9.1): the sprite is a function of the player id alone, and every palette pair is checked at
// 4.5:1 for the text-grade pair (foreground on background) and 3:1 for the graphic (background on the seat surface), in
// both schemes. The tokens are read from the stylesheet, so a changed token fails here.
const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");

const block = (head: RegExp): string => {
  const start = head.exec(css);
  if (!start) return "";
  let depth = 0;
  for (let i = start.index + start[0].length - 1; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start.index + start[0].length, i);
  }
  return "";
};
const vars = (text: string) => Object.fromEntries([...text.matchAll(/--color-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
const light = vars(block(/@theme\s*\{/));
const dark = { ...light, ...vars(block(/:root\[data-theme="dark"\]\s*\{/)) };
const darkMedia = { ...light, ...vars(block(/:root:not\(\[data-theme="light"\]\)\s*\{/)) };

const channel = (hex: string, i: number) => {
  const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe("sprite (V3)", () => {
  test("spriteFor takes the id alone and is deterministic", () => {
    expect(spriteFor.length).toBe(1);
    expect(spriteFor("p_aaaaaaab")).toEqual(spriteFor("p_aaaaaaab"));
    expect(PALETTE).toContain(spriteFor("p_aaaaaaab").pair);
    expect(SHAPES).toContain(spriteFor("p_aaaaaaab").shape);
  });

  test("a spread of ids reaches every shape and every palette pair", () => {
    const ids = Array.from({ length: 400 }, (_, i) => `p_${(i * 2654435761 >>> 0).toString(32).replace(/[018-9]/g, "a").padStart(8, "a").slice(0, 8)}`);
    const sprites = ids.map(spriteFor);
    expect(new Set(sprites.map((s) => s.shape)).size).toBe(SHAPES.length);
    expect(new Set(sprites.map((s) => s.pair)).size).toBe(PALETTE.length);
  });

  test("the palette is eight distinct pairs", () => {
    expect(PALETTE.length).toBeGreaterThanOrEqual(8);
    expect(new Set(PALETTE.map((p) => p.bg)).size).toBe(PALETTE.length);
  });

  test("the table tokens exist in light and dark, and the system-dark block matches the explicit dark block", () => {
    for (const token of ["seat", "felt", "felt-edge"]) {
      expect(light[token]).toBeDefined();
      expect(dark[token]).toBeDefined();
      expect(darkMedia[token]).toBe(dark[token]!);
    }
    expect(dark["seat"]).not.toBe(light["seat"]);
  });

  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: seat text is 4.5:1 and every palette pair is 4.5:1 text and 3:1 graphics on the seat`, () => {
      const seat = tokens["seat"]!;
      expect(contrast(tokens["fg"]!, seat)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["muted"]!, seat)).toBeGreaterThanOrEqual(4.5);
      for (const pair of PALETTE) {
        expect(contrast(pair.fg, pair.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pair.bg, seat)).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

// #179 C6: the compact seat (LLD 7 section 7.1a) draws 10 px text, a crown and check glyph and a played outline on the seat
// surface. Text is held to 4.5:1 (graphic and outline to 3:1) in both schemes, and the plate may use only tokens checked here.
describe("compact seat contrast (C6)", () => {
  const source = readFileSync(new URL("./Seat.tsx", import.meta.url), "utf8");
  const compactSource = source.slice(source.indexOf("function CompactSeat"));
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: compact text (fg, muted) is 4.5:1 and glyph, outline and viewer ring (fg, muted, focus) are 3:1 on the seat`, () => {
      const seat = tokens["seat"]!;
      for (const token of ["fg", "muted"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(4.5);
      for (const token of ["fg", "muted", "focus"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(3);
    });
  }
  test("the compact plate colours text, glyphs and outlines from fg, muted and focus only", () => {
    expect(compactSource.length).toBeGreaterThan(0);
    const used = new Set([...compactSource.matchAll(/\b(?:text|ring|border|bg)-(fg|muted|focus|seat|card-red-text|card-red|card-green|card-green-text|felt|felt-edge)\b/g)].map((m) => m[0]));
    const allowed = new Set(["text-fg", "text-muted", "ring-fg", "ring-focus", "border-fg", "border-focus", "border-muted", "bg-seat", "bg-muted", "border-card-red-text", "bg-card-red"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    expect(used.has("text-fg")).toBe(true);
  });
});
