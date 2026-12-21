import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as slots from "./slots";

// #224 (LLD 7 section 7.1a Layout): one clearance token between the header cell and the table box, mirrored here so the
// landscape column (#242) can read it, and pinned against the CSS so the two cannot drift.
const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");
const constant = (name: string): unknown => (slots as Record<string, unknown>)[name];

/** The declaration block of the first rule whose selector is exactly `selector`. */
const ruleOf = (selector: string): string => {
  const open = css.indexOf(`${selector} {`);
  expect(open, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(open, css.indexOf("}", open));
};
const pxOf = (value: string): number => (value.endsWith("rem") ? Number.parseFloat(value) * 16 : Number.parseFloat(value));

describe("table clearance (CL3)", () => {
  test("the reserved gap above the felt's rim is at least the 6 px visible gap", () => {
    const clearance = constant("TABLE_CLEARANCE_PX");
    const rim = constant("TABLE_RIM_PX");
    expect(typeof clearance).toBe("number");
    expect(typeof rim).toBe("number");
    expect((clearance as number) - (rim as number)).toBeGreaterThanOrEqual(6);
  });

  test(".tbl declares --table-clearance and uses it for its top margin, equal to TABLE_CLEARANCE_PX", () => {
    const rule = ruleOf(".tbl");
    const declared = /--table-clearance:\s*([\d.]+(?:rem|px))/.exec(rule);
    expect(declared, ".tbl declares --table-clearance").not.toBeNull();
    expect(rule).toMatch(/margin-top:\s*var\(--table-clearance\)/);
    expect(pxOf(declared![1]!)).toBe(constant("TABLE_CLEARANCE_PX") as number);
  });

  test("the felt's outward rings reach TABLE_RIM_PX beyond the box", () => {
    const rule = ruleOf("[data-felt-surface]");
    const shadow = /box-shadow:([^;]*);/.exec(rule)![1]!;
    // A rim ring is a zero-offset, zero-blur shadow; its spread is how far it reaches. The soft drop shadow is not a ring.
    const rings = [...shadow.matchAll(/(?:^|,)\s*0 0 0 (\d+)px/g)].map((m) => Number(m[1]));
    expect(rings.length).toBeGreaterThan(0);
    expect(Math.max(...rings)).toBe(constant("TABLE_RIM_PX") as number);
  });
});
