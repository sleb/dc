import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// #277 (LLD 7 section 9.1, TT4/TT12): the stylesheet's keyboard focus ring is the exact rule
// `:focus-visible { outline: 3px solid var(--color-focus); outline-offset: 2px }` in @layer base. Browser specs assert
// only that a focused target draws a focus-visible ring; the exact width, style, colour token and offset live here.
// Planted mutations prove the guard can fail for the stated reason.
const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");

function blockAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error("unclosed block");
}

function baseLayer(source: string): string {
  const start = source.indexOf("@layer base");
  return start < 0 ? "" : blockAt(source, source.indexOf("{", start));
}

function focusRule(source: string): string {
  const base = baseLayer(source);
  const at = base.indexOf(":focus-visible");
  if (at < 0) return "";
  return blockAt(base, base.indexOf("{", at));
}

function focusProblems(source: string): string[] {
  const base = baseLayer(source);
  if (base === "") return ["@layer base missing"];
  const rule = focusRule(source);
  if (rule === "") return [":focus-visible rule missing from @layer base"];
  const problems: string[] = [];
  if (!/outline:\s*3px\s+solid\s+var\(--color-focus\)\s*;/.test(rule)) problems.push("outline: 3px solid var(--color-focus)");
  if (!/outline-offset:\s*2px\s*;/.test(rule)) problems.push("outline-offset: 2px");
  return problems;
}

describe(":focus-visible rule (#277, LLD 7 section 9.1)", () => {
  test("the base layer defines the exact 3 px focus-colour ring with a 2 px offset", () => {
    expect(focusProblems(css)).toEqual([]);
    const rule = focusRule(css);
    expect(rule).toMatch(/outline:\s*3px\s+solid\s+var\(--color-focus\)\s*;/);
    expect(rule).toMatch(/outline-offset:\s*2px\s*;/);
  });

  test("planted controls: a missing rule, wrong width, wrong colour token or wrong offset fails the same guard", () => {
    expect(focusProblems(css.replace(/:focus-visible\s*\{[^}]*\}/, ""))).toEqual([":focus-visible rule missing from @layer base"]);
    expect(focusProblems(css.replace("outline: 3px solid var(--color-focus);", "outline: 2px solid var(--color-focus);"))).toEqual([
      "outline: 3px solid var(--color-focus)",
    ]);
    expect(focusProblems(css.replace("solid var(--color-focus)", "solid var(--color-fg)"))).toEqual([
      "outline: 3px solid var(--color-focus)",
    ]);
    expect(focusProblems(css.replace("outline-offset: 2px;", "outline-offset: 0;"))).toEqual(["outline-offset: 2px"]);
  });
});
