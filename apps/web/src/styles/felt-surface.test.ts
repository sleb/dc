import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// FR1b (#210; LLD 7 sections 7.1a and 9.1): the felt's rim, stripe texture and table shadow are decorative CSS on
// `[data-felt-surface]` only, drawn from the felt tokens, with no image asset. The rule uses `background-image` (never
// `background` or `background-color`) so the `bg-felt` utility still supplies the fill.
const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");

function blockAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error("unclosed block");
}
const components = blockAt(css, css.indexOf("{", css.indexOf("@layer components")));
const ruleStart = components.indexOf("[data-felt-surface]");
const rule = ruleStart < 0 ? "" : blockAt(components, components.indexOf("{", ruleStart));

describe("[data-felt-surface] rule (#210, FR1b)", () => {
  test("a rule for [data-felt-surface] exists in @layer components", () => {
    expect(ruleStart, "[data-felt-surface] in @layer components").toBeGreaterThanOrEqual(0);
  });
  test("the stripe is a repeating-linear-gradient background-image over the stripe token", () => {
    expect(rule).toMatch(/background-image:[^;]*repeating-linear-gradient\([^;]*var\(--color-felt-stripe\)/);
  });
  test("the shadow stack carries the rim and outline tokens and a fixed rgba(0,0,0,.22) shadow", () => {
    const shadow = /box-shadow:([^;]*);/.exec(rule)?.[1] ?? "";
    expect(shadow).toContain("var(--color-felt-rim)");
    expect(shadow).toContain("var(--color-felt-outline)");
    expect(shadow).toMatch(/rgba\(0,\s*0,\s*0,\s*\.22\)/);
  });
  test("it sets background-image only: no background or background-color shorthand, so bg-felt still wins", () => {
    expect(rule).not.toMatch(/(^|[\s;])background(-color)?\s*:/);
  });
  test("the rule has no url(: no image asset", () => {
    expect(rule).not.toContain("url(");
  });
  test("no other selector carries the rim, stripe or outline tokens", () => {
    const outside = css.replace(rule, "");
    for (const name of ["felt-stripe", "felt-rim", "felt-outline"]) {
      const uses = [...outside.matchAll(new RegExp(`var\\(--color-${name}\\)`, "g"))];
      expect([name, uses.length]).toEqual([name, 0]);
    }
  });
});

describe("no-other-selector check can fail (#210 planted control)", () => {
  test("a second selector using the rim token is detected outside the rule", () => {
    const planted = `${css}\n.x { box-shadow: 0 0 0 1px var(--color-felt-rim); }`;
    expect(planted.replace(rule, "").includes("var(--color-felt-rim)")).toBe(true);
  });
});
