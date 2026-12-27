import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// A4 (#166; WC12, LLD 7 section 9.1 and 7.1a): every pair the table draws meets WCAG 2.1 contrast, in both schemes: the
// seat, its badges, the compact plate's text, glyphs, outline and ring, the green and pool cards, and the paused outline.
// The values come from the real stylesheet, so a token changed without rechecking its pairs fails here. The felt, its
// edge, rim, stripe and outline are decorative (`aria-hidden`, pinned by TableScene tests) so 1.4.11 does not apply to them (recorded deviation);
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

/** Text: 4.5:1. Seat text (`fg`, `muted`), the viewer plate (`fg` on `seat-you`), badges and captions, the cards and the error line. */
const TEXT_PAIRS = [
  ["fg", "bg"], ["muted", "bg"], ["danger", "bg"],
  ["fg", "seat"], ["muted", "seat"], ["fg", "seat-you"], ["card-red-text", "card-red"], ["card-green-text", "card-green"],
  // #232: the decorative lobby/writing centre label paints the existing white card-green-text token on the felt.
  ["card-green-text", "felt"],
] as const;
/** Non-text: 3:1. Focus, the viewer ring, the judge ring, glyphs and the played outline (`fg`), badge borders (`muted`). */
const UI_PAIRS = [
  ["focus", "bg"], ["focus", "seat"], ["fg", "seat"], ["muted", "seat"],
  ["card-red-text", "card-red"], ["card-green-text", "card-green"],
  ["tile-frame", "tile"], ["tile-frame", "seat"],
  // #196 review, #222: the viewer/judge ring is the avatar tile's own 2 px border, over the green felt (full) or the
  // compact plate's seat surface, so its scheme-aware tokens meet 3:1 against felt, tile and seat in light and dark.
  ["ring-v", "felt"], ["ring-j", "felt"], ["ring-v", "tile"], ["ring-j", "tile"],
  ["ring-v", "seat"], ["ring-j", "seat"],
  // #210: the rings also sit over the lighter felt stripe band.
  ["ring-v", "felt-stripe"], ["ring-j", "felt-stripe"],
] as const;

// V3 (#207): the standings HUD band paints on --color-tile; its text, muted labels and score accent meet 4.5:1 in both
// schemes. A planted low-contrast pair proves the same helper fails a bad accent on the band.
describe("standings HUD band contrast (#207, V3)", () => {
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: HUD band text, muted labels and score accent meet 4.5:1 on the tile band`, () => {
      expect(tokens.get("hud-score"), "hud-score token").toBeDefined();
      for (const fg of ["fg", "muted", "hud-score"]) {
        expect(contrast(token(tokens, fg), token(tokens, "tile")), `${scheme} ${fg} on tile`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
  test("the score accent is scheme-aware: #1b6b3a light and #8fd3a7 dark", () => {
    expect(light.get("hud-score")).toBe("#1b6b3a");
    expect(dark.get("hud-score")).toBe("#8fd3a7");
  });
  test("planted low-contrast control: the dark accent on the light band fails 4.5:1", () => {
    expect(contrast("#8fd3a7", token(light, "tile"))).toBeLessThan(4.5);
  });
});

// #230 M3/M6: the viewer's name and score plate is tinted with a scheme-aware gold/amber token; fg meets 4.5:1 on it in
// both schemes, the values are pinned, and a planted dark-fg on the light gold fails.
describe("viewer plate contrast (#230, M3/M6)", () => {
  test("the viewer plate accent is scheme-aware: #f5c26b light gold and #8a5514 dark deep amber", () => {
    expect(light.get("seat-you"), "seat-you light").toBe("#f5c26b");
    expect(dark.get("seat-you"), "seat-you dark").toBe("#8a5514");
  });
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: fg on seat-you meets 4.5:1`, () => {
      expect(contrast(token(tokens, "fg"), token(tokens, "seat-you")), `${scheme} fg on seat-you`).toBeGreaterThanOrEqual(4.5);
    });
  }
  test("planted low-contrast control: dark fg on the light gold fails 4.5:1", () => {
    expect(contrast(token(dark, "fg"), light.get("seat-you")!)).toBeLessThan(4.5);
  });
});

// PA1-V4 (#208): the pause banner paints its text `fg` on the `tile` band and the decorative pause glyph `danger` on it;
// text meets 4.5:1 and the glyph 3:1 in both schemes, with no new token. A planted pale red proves the same helper fails
// a low-contrast glyph on the light band.
describe("pause banner contrast (#208, PA1-V4)", () => {
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: banner text fg on tile meets 4.5:1 and glyph danger on tile meets 3:1`, () => {
      expect(contrast(token(tokens, "fg"), token(tokens, "tile")), `${scheme} fg on tile`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token(tokens, "danger"), token(tokens, "tile")), `${scheme} danger on tile`).toBeGreaterThanOrEqual(3);
    });
  }
  test("planted low-contrast control: a pale glyph red on the light tile fails 3:1", () => {
    expect(contrast("#e6c7c3", token(light, "tile"))).toBeLessThan(3);
  });
});

// FR1a (#210): the felt rim, stripe and outline tokens. The stripe is a subtle band over the felt (under 1.3:1) and the
// rim is a wood tone distinct from the felt edge and the page. A planted control proves the mockup's darker stripe fails.
describe("felt rim, stripe and outline tokens (#210, FR1a)", () => {
  const PINNED = {
    light: { "felt-stripe": "#357552", "felt-rim": "#8a5a2b", "felt-outline": "#3b2712" },
    dark: { "felt-stripe": "#2a5c40", "felt-rim": "#5c3d1e", "felt-outline": "#000000" },
  } as const;
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: the three tokens exist with their pinned values`, () => {
      for (const [name, hex] of Object.entries(PINNED[scheme])) expect(tokens.get(name), `${scheme} ${name}`).toBe(hex);
    });
    test(`${scheme}: the stripe is under 1.3:1 against the felt`, () => {
      expect(contrast(token(tokens, "felt-stripe"), token(tokens, "felt"))).toBeLessThan(1.3);
    });
    test(`${scheme}: the rim differs from the felt edge and is at least 1.2:1 against bg`, () => {
      expect(token(tokens, "felt-rim")).not.toBe(token(tokens, "felt-edge"));
      expect(contrast(token(tokens, "felt-rim"), token(tokens, "bg"))).toBeGreaterThanOrEqual(1.2);
    });
  }
  test("planted control: the mockup's dark stripe #285C3F against the light ring-v fails 3:1", () => {
    expect(contrast("#285c3f", token(light, "ring-v"))).toBeLessThan(3);
  });
});


// #231 (LLD 7 section 9.1): the felt green card's dark pixel edge token, matching the mockup's --pix; pinned light/dark
// values, distinct from card green and felt in both schemes, with a planted wrong-value control.
describe("felt green card edge token (#231, V1)", () => {
  const PINNED = { light: "#1a1a1a", dark: "#050505" } as const;
  const edgeProblems = (scheme: "light" | "dark", tokens: Map<string, string>): string[] => {
    const problems: string[] = [];
    const value = tokens.get("card-edge");
    if (value === undefined) return ["missing card-edge"];
    if (value !== PINNED[scheme]) problems.push(`pinned ${value}`);
    for (const other of ["card-green", "felt"]) {
      const o = tokens.get(other);
      if (o !== undefined && o.toLowerCase() === value.toLowerCase()) problems.push(`same as ${other}`);
    }
    return problems;
  };
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: --color-card-edge is the pinned dark pixel edge, distinct from card green and felt`, () => {
      expect(token(tokens, "card-edge")).toBe(PINNED[scheme]);
      expect(edgeProblems(scheme, tokens)).toEqual([]);
      expect(token(tokens, "card-edge")).not.toBe(token(tokens, "card-green"));
      expect(token(tokens, "card-edge")).not.toBe(token(tokens, "felt"));
    });
  }
  test("planted wrong-value control: the card green hex as the edge fails the distinctness helper", () => {
    const planted = new Map(light);
    planted.set("card-edge", light.get("card-green")!);
    expect(edgeProblems("light", planted)).toContain("same as card-green");
  });
});

// #226 (LLD 7 section 9.1): the round result's gold frame/tile highlight is its own scheme-aware token (seat-you dark is too
// dark on the felt), and the sparkle blue token is pinned in both schemes. The decorative sparkle colours are aria-hidden
// decoration like the felt, so only the gold frame/tile highlight carries a 3:1 pair against the felt and its stripe.
describe("round result gold and sparkle tokens (#226)", () => {
  const PINNED = { light: { "result-gold": "#f5c26b", "sparkle-blue": "#2c6e8f" }, dark: { "result-gold": "#f0c060", "sparkle-blue": "#2c6e8f" } } as const;
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: result-gold and sparkle-blue exist with their pinned values`, () => {
      for (const [name, hex] of Object.entries(PINNED[scheme])) expect(tokens.get(name), `${scheme} ${name}`).toBe(hex);
    });
    test(`${scheme}: result-gold meets 3:1 on the felt and the felt stripe`, () => {
      for (const bg of ["felt", "felt-stripe"]) {
        expect(contrast(token(tokens, "result-gold"), token(tokens, bg)), `${scheme} result-gold on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
  test("result-gold is scheme-aware while sparkle-blue is the same #2c6e8f decoration in both", () => {
    expect(light.get("result-gold")).not.toBe(dark.get("result-gold"));
    expect(light.get("sparkle-blue")).toBe("#2c6e8f");
    expect(dark.get("sparkle-blue")).toBe("#2c6e8f");
  });
  test("planted low-contrast control: the dark seat-you amber as the gold frame fails 3:1 on the dark felt", () => {
    expect(contrast(token(dark, "seat-you"), token(dark, "felt"))).toBeLessThan(3);
  });
});

// #227 (LLD 7 section 9.1): the over result's pixel podium uses scheme-aware gold/silver/bronze tokens and a paired ink, so
// the step text meets 4.5:1 and each medal step meets 3:1 against bg and tile in both schemes; planted low-contrast controls fail.
describe("podium medal tokens (#227)", () => {
  const PINNED = {
    light: { "podium-gold": "#8a6200", "podium-silver": "#59636e", "podium-bronze": "#8f4b1f" },
    dark: { "podium-gold": "#f0c060", "podium-silver": "#c3c9d1", "podium-bronze": "#d9925a" },
  } as const;
  const MEDALS = ["podium-gold", "podium-silver", "podium-bronze"] as const;
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: podium tokens exist with their pinned values and are scheme-aware`, () => {
      for (const [name, hex] of Object.entries(PINNED[scheme])) expect(tokens.get(name), `${scheme} ${name}`).toBe(hex);
      expect(dark.get("podium-gold")).not.toBe(light.get("podium-gold"));
      expect(dark.get("podium-silver")).not.toBe(light.get("podium-silver"));
      expect(dark.get("podium-bronze")).not.toBe(light.get("podium-bronze"));
    });
    test(`${scheme}: podium text (bg) on every medal meets 4.5:1 and every medal meets 3:1 on bg and tile`, () => {
      for (const medal of MEDALS) {
        expect(contrast(token(tokens, "bg"), token(tokens, medal)), `${scheme} text on ${medal}`).toBeGreaterThanOrEqual(4.5);
        for (const bg of ["bg", "tile"]) expect(contrast(token(tokens, medal), token(tokens, bg)), `${scheme} ${medal} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
  test("planted low-contrast controls: the mock light gold and white-on-gold both fail their thresholds", () => {
    expect(contrast("#f5c26b", token(light, "bg"))).toBeLessThan(3);
    expect(contrast("#ffffff", "#f5c26b")).toBeLessThan(4.5);
  });
});

// #259 (LLD 7 section 9.1): the pixel start screens reuse `card-edge` as ink and text on gold and `result-gold` as the
// gold current tab, so dark ink on gold must meet 4.5:1 in both schemes with no new token; a planted muted-on-gold fails.
describe("pixel start-screen ink on gold contrast (#259, V5)", () => {
  for (const [scheme, tokens] of [["light", light], ["dark", dark]] as const) {
    test(`${scheme}: card-edge on result-gold meets 4.5:1`, () => {
      expect(contrast(token(tokens, "card-edge"), token(tokens, "result-gold")), `${scheme} card-edge on result-gold`).toBeGreaterThanOrEqual(4.5);
    });
  }
  test("planted low-contrast control: muted on the light gold fails 4.5:1", () => {
    expect(contrast(token(light, "muted"), token(light, "result-gold"))).toBeLessThan(4.5);
  });
});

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

    // The pause dims only the decorative felt surface, the avatars and the played outline. The outline is the one dimmed
    // state signal, so its 50% composite (ring-v over the seat, #230) must still read at 3:1. Text never dims (A7 walks
    // the scene and the felt's green card; since #197 the pool cards are text-free), so there is no text composite to
    // compute here: the undimmed pairs above are the proof.
    test(`${scheme}: the paused played outline still meets 3:1`, () => {
      const seat = token(tokens, "seat");
      expect(contrast(over(token(tokens, "ring-v"), seat, 0.5), seat)).toBeGreaterThanOrEqual(3);
    });
  }
});
