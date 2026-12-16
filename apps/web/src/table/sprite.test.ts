import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as spriteModule from "./sprite";
import { PALETTE, SHAPES, spriteFor } from "./sprite";

// A1/A2 (LLD 7 sections 7.1a and 9.1, #180): an 8x8 multi-tone pixel character built in code from the player id alone.
// A fixed seed set reaches every shape, palette and hair/accessory variant (6 x 8 x 4 = 192 combos); there are no asset files.
// Every drawn colour is contrast-checked against the tile and the seat surface in light and dark, and the tile/frame tokens
// must exist and stay identical in the system-dark block.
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

const shapes = spriteModule.GRIDS as Record<string, string> | undefined;
const variants = spriteModule.VARIANTS as readonly (readonly (readonly [number, number])[])[] | undefined;
const ink = spriteModule.INK as string | undefined;

describe("sprite (A1, #180)", () => {
  test("spriteFor takes the id alone and is deterministic", () => {
    expect(spriteFor.length).toBe(1);
    expect(spriteFor("p_aaaaaaab")).toEqual(spriteFor("p_aaaaaaab"));
    expect(PALETTE).toContain(spriteFor("p_aaaaaaab").pair);
    expect(SHAPES).toContain(spriteFor("p_aaaaaaab").shape);
  });

  test("a spread of ids reaches every shape, palette and variant (~192 combos)", () => {
    const ids = Array.from({ length: 2400 }, (_, i) => `p_${(i * 2654435761 >>> 0).toString(32).replace(/[018-9]/g, "a").padStart(8, "a").slice(0, 8)}`);
    const sprites = ids.map(spriteFor);
    expect(new Set(sprites.map((s) => s.shape)).size).toBe(SHAPES.length);
    expect(new Set(sprites.map((s) => s.pair)).size).toBe(PALETTE.length);
    expect(new Set(sprites.map((s) => s.variant)).size).toBe(4);
    expect(new Set(sprites.map((s) => `${s.shape}|${s.pair.bg}|${s.variant}`)).size).toBe(SHAPES.length * PALETTE.length * 4);
    expect(SHAPES.length * PALETTE.length * 4).toBe(192);
  });

  test("every shape is a hand-authored 8x8 multi-tone grid (no asset files or imports)", () => {
    expect(shapes).toBeDefined();
    expect(variants?.length).toBe(4);
    expect(ink).toBeDefined();
    for (const shape of SHAPES) {
      const grid = shapes![shape]!;
      expect(grid.length, shape).toBe(64);
      expect([...grid].every((c) => ".SHE".includes(c)), shape).toBe(true);
      expect(new Set(grid).size, shape).toBeGreaterThanOrEqual(3);
    }
    const source = readFileSync(new URL("./sprite.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\.(?:png|jpe?g|webp|gif)\b|data:image/i);
  });

  test("hair variants never paint over a skin cell", () => {
    for (const shape of SHAPES) {
      const grid = shapes![shape]!;
      for (const [vi, variant] of variants!.entries()) {
        for (const [x, y] of variant) {
          expect(grid[y! * 8 + x!], `${shape} variant ${vi} (${x},${y})`).not.toBe("S");
        }
      }
    }
  });

  test("the palette is eight distinct multi-tone palettes", () => {
    expect(PALETTE.length).toBeGreaterThanOrEqual(8);
    expect(new Set(PALETTE.map((p) => p.bg)).size).toBe(PALETTE.length);
    for (const pair of PALETTE) {
      expect(pair.fg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(pair.hair).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test("the table and tile tokens exist in light and dark, and the system-dark block matches the explicit dark block", () => {
    for (const token of ["seat", "felt", "felt-edge", "tile", "tile-frame", "ring-viewer", "ring-judge"]) {
      expect(light[token], `light ${token}`).toBeDefined();
      expect(dark[token], `dark ${token}`).toBeDefined();
      expect(darkMedia[token], `media dark ${token}`).toBe(dark[token]!);
    }
    expect(dark["seat"]).not.toBe(light["seat"]);
    expect(dark["tile"]).not.toBe(light["tile"]);
  });

  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: seat text, tile/frame and every drawn sprite colour meet contrast on the tile and seat`, () => {
      const seat = tokens["seat"]!;
      const tile = tokens["tile"]!;
      const frame = tokens["tile-frame"]!;
      expect(contrast(tokens["fg"]!, seat)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["muted"]!, seat)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(frame, tile)).toBeGreaterThanOrEqual(3);
      expect(contrast(frame, seat)).toBeGreaterThanOrEqual(3);
      for (const pair of PALETTE) {
        expect(contrast(pair.fg, pair.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pair.bg, seat)).toBeGreaterThanOrEqual(3);
        expect(contrast(pair.bg, tile)).toBeGreaterThanOrEqual(3);
        expect(contrast(pair.hair, pair.bg)).toBeGreaterThanOrEqual(3);
        expect(contrast(ink!, pair.fg)).toBeGreaterThanOrEqual(3);
        expect(contrast(ink!, pair.bg)).toBeGreaterThanOrEqual(3);
      }
      // #181: the toss card-back accent uses fg on tile (the frame token), which must read at 3:1 in both schemes.
      expect(contrast(tokens["fg"]!, tokens["tile"]!)).toBeGreaterThanOrEqual(3);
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
    const used = new Set([...compactSource.matchAll(/\b(?:text|ring|border|bg)-(fg|muted|focus|seat|card-red-text|card-red|card-green|card-green-text|felt|felt-edge|tile|tile-frame)\b/g)].map((m) => m[0]));
    const allowed = new Set(["text-fg", "text-muted", "ring-fg", "ring-focus", "border-fg", "border-focus", "border-muted", "bg-seat", "bg-muted", "border-card-red-text", "bg-card-red", "border-tile-frame", "bg-tile"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    expect(used.has("text-fg")).toBe(true);
  });
});

// #196 V5: extend the compact token guard to the full seat (LLD 7 section 7.1a). The outer seat is transparent, so each
// visible text block (plate, caption bubble, badge chips) paints its own bg-seat; text is fg/muted and rings fg/focus on it.
describe("full seat contrast and token guard (#196, V5)", () => {
  const source = readFileSync(new URL("./Seat.tsx", import.meta.url), "utf8");
  const fullSource = source.slice(source.indexOf("function FullSeat"), source.indexOf("function CompactSeat"));
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: full-seat text (fg, muted) is 4.5:1 on seat and viewer/judge rings are 3:1 on felt and tile`, () => {
      const seat = tokens["seat"]!;
      for (const token of ["fg", "muted"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(4.5);
      for (const ring of ["ring-viewer", "ring-judge"]) for (const bg of ["felt", "tile"]) {
        expect(contrast(tokens[ring]!, tokens[bg]!), `${ring} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
  test("the full seat uses fg, muted and seat-ring tokens only and paints bg-seat on each of its three visible text blocks", () => {
    expect(fullSource.length).toBeGreaterThan(0);
    const used = new Set([...fullSource.matchAll(/\b(?:text|ring|border|bg)-(fg|muted|focus|seat|card-red-text|card-red|card-green|card-green-text|felt|felt-edge|tile|tile-frame|viewer|judge)\b/g)].map((m) => m[0]));
    const allowed = new Set(["text-fg", "text-muted", "ring-fg", "ring-focus", "ring-viewer", "ring-judge", "border-fg", "border-focus", "border-muted", "bg-seat", "bg-muted"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    expect(used.has("bg-seat")).toBe(true);
    expect(used.has("text-fg")).toBe(true);
    expect(used.has("text-muted")).toBe(true);
    expect(used.has("ring-viewer")).toBe(true);
    expect(used.has("ring-judge")).toBe(true);
    expect((fullSource.match(/\bbg-seat\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(fullSource).not.toContain("sr-only");
    expect(fullSource).not.toContain("line-clamp-" + "3");
  });
});
