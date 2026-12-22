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
      expect([...grid].every((c) => ".SHTE".includes(c)), shape).toBe(true);
      expect(new Set(grid).size, shape).toBeGreaterThanOrEqual(5);
    }
    const source = readFileSync(new URL("./sprite.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\.(?:png|jpe?g|webp|gif)\b|data:image/i);
  });

  test("hair variants never paint over a skin, shirt or eye cell", () => {
    for (const shape of SHAPES) {
      const grid = shapes![shape]!;
      for (const [vi, variant] of variants!.entries()) {
        for (const [x, y] of variant) {
          expect("STE".includes(grid[y! * 8 + x!]!), `${shape} variant ${vi} (${x},${y})`).toBe(false);
        }
      }
    }
  });

  // #212 AV1-a to AV1-c: three painted regions (hair H, skin S, shirt T) plus eyes and mouth E, so the avatar reads as a
  // character, not a face-coloured blob. Hair sits above the face, the shirt on the two bottom rows, joined to the face.
  test("every grid has hair, skin, shirt and eye cells, at least three of each colour region", () => {
    for (const shape of SHAPES) {
      const grid = shapes![shape]!;
      const count = (ch: string) => [...grid].filter((c) => c === ch).length;
      for (const ch of "HST") expect(count(ch), `${shape} ${ch}`).toBeGreaterThanOrEqual(3);
      expect(count("E"), `${shape} E`).toBeGreaterThanOrEqual(2);
    }
  });

  test("the shirt is on rows 6 and 7 only, in one piece joined to the skin; hair never reaches the shirt rows", () => {
    for (const shape of SHAPES) {
      const grid = shapes![shape]!;
      const at = (x: number, y: number) => (x < 0 || x > 7 || y < 0 || y > 7 ? "." : grid[y * 8 + x]!);
      const shirt: Array<[number, number]> = [];
      for (let i = 0; i < 64; i++) {
        const [x, y] = [i % 8, Math.floor(i / 8)] as const;
        if (grid[i] === "T") {
          expect(y, `${shape} shirt (${x},${y})`).toBeGreaterThanOrEqual(6);
          shirt.push([x, y]);
        }
        if (grid[i] === "H") expect(y, `${shape} hair (${x},${y})`).toBeLessThan(6);
      }
      const seen = new Set<string>();
      const stack = shirt.slice(0, 1);
      while (stack.length > 0) {
        const [x, y] = stack.pop()!;
        if (seen.has(`${x},${y}`) || at(x, y) !== "T") continue;
        seen.add(`${x},${y}`);
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
      expect(seen.size, `${shape} shirt is one piece`).toBe(shirt.length);
      expect(shirt.some(([x, y]) => at(x, y - 1) === "S"), `${shape} shirt touches the skin above`).toBe(true);
    }
  });

  test("the six silhouettes are unique", () => {
    const outline = (shape: (typeof SHAPES)[number]) => [...shapes![shape]!].map((c) => (c === "." ? "." : "#")).join("");
    expect(new Set(SHAPES.map(outline)).size).toBe(SHAPES.length);
  });

  test("the palette is eight distinct multi-tone palettes", () => {
    expect(PALETTE.length).toBeGreaterThanOrEqual(8);
    expect(new Set(PALETTE.map((p) => p.bg)).size).toBe(PALETTE.length);
    for (const pair of PALETTE) {
      for (const colour of [pair.bg, pair.skin, pair.hair, pair.shirt]) expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  // #212 AV1-e: hair, skin and shirt are three different colours inside every palette, apart by 1.3:1 as well as by hex.
  test("every palette's skin, hair and shirt are distinct hex values and at least 1.3:1 apart", () => {
    for (const pair of PALETTE) {
      const regions = [pair.skin, pair.hair, pair.shirt];
      expect(new Set(regions.map((c) => c.toLowerCase())).size, pair.bg).toBe(3);
      for (const [a, b] of [[0, 1], [0, 2], [1, 2]] as const) expect(contrast(regions[a]!, regions[b]!), `${pair.bg} ${a}/${b}`).toBeGreaterThanOrEqual(1.3);
    }
  });

  test("the table and tile tokens exist in light and dark, and the system-dark block matches the explicit dark block", () => {
    for (const token of ["seat", "seat-you", "felt", "felt-edge", "felt-stripe", "felt-rim", "felt-outline", "tile", "tile-frame", "ring-v", "ring-j", "hud-score", "result-gold", "sparkle-blue"]) {
      expect(light[token], `light ${token}`).toBeDefined();
      expect(dark[token], `dark ${token}`).toBeDefined();
      expect(darkMedia[token], `media dark ${token}`).toBe(dark[token]!);
    }
    expect(dark["seat"]).not.toBe(light["seat"]);
    expect(dark["seat-you"]).not.toBe(light["seat-you"]);
    expect(dark["tile"]).not.toBe(light["tile"]);
    expect(dark["hud-score"]).not.toBe(light["hud-score"]);
    expect(dark["result-gold"]).not.toBe(light["result-gold"]);
    expect(light["sparkle-blue"]).toBe("#2c6e8f");
    expect(dark["sparkle-blue"]).toBe("#2c6e8f");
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
        expect(contrast(pair.skin, pair.bg), `${pair.bg} skin`).toBeGreaterThanOrEqual(3);
        expect(contrast(pair.shirt, pair.bg), `${pair.bg} shirt`).toBeGreaterThanOrEqual(3);
        expect(contrast(pair.hair, pair.bg), `${pair.bg} hair`).toBeGreaterThanOrEqual(3);
        expect(contrast(ink!, pair.skin), `${pair.bg} ink on skin`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pair.bg, seat)).toBeGreaterThanOrEqual(3);
        expect(contrast(pair.bg, tile)).toBeGreaterThanOrEqual(3);
        expect(contrast(ink!, pair.bg)).toBeGreaterThanOrEqual(3);
      }
      // #181: the toss card-back accent uses fg on tile (the frame token), which must read at 3:1 in both schemes.
      expect(contrast(tokens["fg"]!, tokens["tile"]!)).toBeGreaterThanOrEqual(3);
    });
  }
});

/** The colour-utility class tokens the token guards police; longest spellings first so `border-ring-v` and `bg-seat-you` stay one token. */
const TOKEN_CLASS = /\b(?:text|ring|border|bg)-(?:card-red-text|card-green-text|result-gold|sparkle-blue|felt-stripe|felt-edge|tile-frame|ring-v|ring-j|card-red|card-green|felt|tile|fg|muted|focus|seat-you|seat|bg|danger|v|j)\b/g;
const colourClasses = (source: string): string[] => [...new Set([...source.matchAll(TOKEN_CLASS)].map((m) => m[0]))].sort();

// #179 C6: the compact seat (LLD 7 section 7.1a) draws 10 px text, a crown and check glyph and a played outline on the seat
// surface. Text is held to 4.5:1 (graphic and outline to 3:1) in both schemes, and the plate may use only tokens checked here.
describe("compact seat contrast (C6)", () => {
  const source = readFileSync(new URL("./Seat.tsx", import.meta.url), "utf8");
  const compactSource = source.slice(source.indexOf("function CompactSeat"));
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: compact text (fg, muted) is 4.5:1 and glyph, outline and ring tokens (fg, muted, ring-v/j) are 3:1 on the seat`, () => {
      const seat = tokens["seat"]!;
      for (const token of ["fg", "muted"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(4.5);
      for (const token of ["fg", "muted", "ring-v", "ring-j"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(3);
    });
  }
  test("the compact plate uses only fg, muted, seat, seat-you, bg, ring-v and card-red colour tokens; it has no focus token, outer ring or coloured ring border (#222, #230)", () => {
    expect(compactSource.length).toBeGreaterThan(0);
    const used = colourClasses(compactSource);
    const allowed = new Set(["border-muted", "bg-seat", "bg-seat-you", "bg-result-gold", "bg-card-green", "text-card-green-text", "bg-muted", "bg-fg", "text-bg", "text-fg", "text-muted", "ring-v", "border-card-red-text", "bg-card-red"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    for (const required of ["text-fg", "bg-seat-you", "ring-v"]) expect(used, required).toContain(required);
    for (const banned of ["ring-focus", "border-focus", "border-fg", "ring-fg", "ring-j", "border-ring-v", "border-ring-j"]) expect(used, banned).not.toContain(banned);
    // Planted controls: an outer ring, a coloured border or a stray colour token trips the same token guard.
    const planted = `${compactSource}\n<span className="border-focus ring-2 ring-focus bg-card-green-text" />`;
    expect(colourClasses(planted).filter((c) => !allowed.has(c))).toEqual(expect.arrayContaining(["border-focus", "ring-focus", "bg-card-green-text"]));
  });
});

// #196 V5: extend the compact token guard to the full seat (LLD 7 section 7.1a). The outer seat is transparent, so each
// visible text block (plate, caption bubble, badge chips) paints its own bg-seat; text is fg/muted anchors on it.
describe("full seat contrast and token guard (#196, V5)", () => {
  const source = readFileSync(new URL("./Seat.tsx", import.meta.url), "utf8");
  const fullSource = source.slice(source.indexOf("function FullSeat"), source.indexOf("function CompactSeat"));
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: full-seat text (fg, muted) is 4.5:1 on the seat`, () => {
      const seat = tokens["seat"]!;
      for (const token of ["fg", "muted"]) expect(contrast(tokens[token]!, seat), token).toBeGreaterThanOrEqual(4.5);
    });
  }
  test("the full seat uses fg, muted, seat, seat-you and ring-v tokens only and paints bg-seat on each of its three visible text blocks; no wrapper ring (#222, #230)", () => {
    expect(fullSource.length).toBeGreaterThan(0);
    const used = colourClasses(fullSource);
    const allowed = new Set(["text-fg", "text-muted", "bg-seat", "bg-seat-you", "bg-result-gold", "bg-card-green", "text-card-green-text", "bg-muted", "ring-v"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    expect(used).toContain("bg-seat");
    expect(used).toContain("bg-seat-you");
    expect(used).toContain("text-fg");
    expect(used).toContain("text-muted");
    expect(used).toContain("ring-v");
    for (const banned of ["ring-j", "ring-fg", "ring-focus", "border-ring-v", "border-ring-j", "border-fg", "border-focus"]) expect(used, banned).not.toContain(banned);
    expect((fullSource.match(/\bbg-seat\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(fullSource).not.toContain("sr-only");
    expect(fullSource).not.toContain("line-clamp-" + "3");
    // Planted stray-colour control: a token outside the guard's allow-list trips it.
    expect(colourClasses(`${fullSource}\n<span className="bg-card-green-text text-danger" />`).filter((c) => !allowed.has(c))).toEqual(expect.arrayContaining(["bg-card-green-text", "text-danger"]));
  });
});

// #226 (LLD 7 section 7.1a, Scene result): the winner tile's gold highlight sits on the seat tile wrapper, never as the
// avatar's own matte: several sprite backgrounds fall under 3:1 on the light gold, so the matte stays bg-tile and a planted
// gold matte on Avatar fails the same token guard.
describe("winner gold highlight keeps the avatar tile matte (#226)", () => {
  const avatarSource = readFileSync(new URL("./Avatar.tsx", import.meta.url), "utf8");
  const allowed = new Set(["border-ring-v", "border-ring-j", "border-tile-frame", "bg-tile"]);
  test("Avatar.tsx keeps bg-tile and no gold/sparkle colour token; a planted gold matte fails both the token guard and contrast", () => {
    const used = colourClasses(avatarSource);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    expect(used).toContain("bg-tile");
    const planted = avatarSource.replace("bg-tile", "bg-result-gold");
    expect(planted).not.toBe(avatarSource);
    expect(colourClasses(planted).filter((c) => !allowed.has(c))).toContain("bg-result-gold");
    // The planted gold matte really breaks sprite contrast: at least one palette background falls below 3:1 on the light gold.
    const lightGold = light["result-gold"]!;
    expect(Math.min(...PALETTE.map((p) => contrast(p.bg, lightGold)))).toBeLessThan(3);
  });
});

// #222: the avatar tile's own 2 px border carries the viewer/judge ring, so the token guard lives on Avatar.tsx and Seat.tsx
// only passes the ring role to it (never a wrapper ring class or the compact plate's old outer ring/border).
describe("avatar tile border and ring token guard (#222)", () => {
  const seat = readFileSync(new URL("./Seat.tsx", import.meta.url), "utf8");
  const avatarSource = readFileSync(new URL("./Avatar.tsx", import.meta.url), "utf8");
  test("Avatar.tsx colours its tile and border from the tile, frame and ring tokens only; planted stray tokens fail", () => {
    const used = colourClasses(avatarSource);
    const allowed = new Set(["border-ring-v", "border-ring-j", "border-tile-frame", "bg-tile"]);
    for (const c of used) expect(allowed.has(c), c).toBe(true);
    for (const required of ["border-ring-v", "border-ring-j", "border-tile-frame", "bg-tile"]) expect(used, required).toContain(required);
    const planted = `${avatarSource}\n<span className="border-felt text-danger" />`;
    expect(colourClasses(planted).filter((c) => !allowed.has(c))).toEqual(expect.arrayContaining(["border-felt", "text-danger"]));
  });
  const seatRingProblems = (source: string): string[] => {
    const problems: string[] = [];
    if ((source.match(/ring=\{seat\.isViewer \? "viewer" : spotlight \? "judge" : null\}/g) ?? []).length !== 2) problems.push("ring-role");
    const lines = source.split("\n").filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line));
    const outlines = lines.filter((line) => line.includes("data-outline"));
    if (outlines.length !== 2) problems.push("outline-layers");
    for (const line of outlines) if (!line.includes("ring-2 ring-v")) problems.push("outline-ring-v");
    for (const line of lines) {
      if (line.includes("data-outline")) continue;
      if (/\bring-v\b/.test(line)) problems.push("ring-v-off-outline");
      if (/\bring-(?:2|j|fg|focus)\b/.test(line)) problems.push("wrapper-ring");
      if (/\bborder-(?:focus|fg|ring-[vj])\b/.test(line)) problems.push("coloured-border");
    }
    return [...new Set(problems)];
  };
  test("Seat.tsx passes the ring role to Avatar at both densities, draws the played marker on its own [data-outline] layer with ring-v and carries no wrapper ring or coloured plate border", () => {
    expect(seatRingProblems(seat)).toEqual([]);
    const planted = seat.replaceAll('data-seat-tile className={winner ? "relative shrink-0 rounded-md -translate-y-1 bg-result-gold p-0.5 shadow-[0_4px_0_var(--color-tile-frame)]" : "relative shrink-0 rounded-md"}', 'data-seat-tile className="relative shrink-0 rounded-md ring-j border-fg"');
    expect(planted).not.toBe(seat);
    expect(seatRingProblems(planted)).toEqual(expect.arrayContaining(["wrapper-ring", "coloured-border"]));
    // Planted old/broken controls: played outline on the avatar border (a wrapper ring or a border-coloured border), the old
    // ring-fg outline, and a changed ring-role handoff all fail the same guard.
    expect(seatRingProblems(seat.replaceAll('data-seat-tile className={winner ? "relative shrink-0 rounded-md -translate-y-1 bg-result-gold p-0.5 shadow-[0_4px_0_var(--color-tile-frame)]" : "relative shrink-0 rounded-md"}', 'data-seat-tile className="relative shrink-0 rounded-md ring-v border-ring-v"'))).toEqual(expect.arrayContaining(["ring-v-off-outline", "coloured-border"]));
    expect(seatRingProblems(seat.replace("rounded-md ring-2 ring-v", "rounded-md ring-2 ring-fg"))).toContain("outline-ring-v");
    expect(seatRingProblems(seat.replace('ring={seat.isViewer ? "viewer" : spotlight ? "judge" : null}', 'ring="viewer"'))).toContain("ring-role");
  });
});
