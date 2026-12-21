import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TABLE_BOX_CELL, TABLE_BOX_CELL_BELOW, TABLE_CLEARANCE_PX, TABLE_RIM_PX } from "./slots";

// #224 (LLD 7 section 7.1a Layout): one clearance between the header cell and the table box, the `.tbl` top margin, mirrored
// here so the landscape column (#242) can read it, and pinned against the CSS so the two cannot drift.
const css = readFileSync(new URL("../styles/index.css", import.meta.url), "utf8");

/** The declaration block of the first rule whose selector is exactly `selector`. */
const ruleOf = (selector: string): string => {
  const open = css.indexOf(`${selector} {`);
  expect(open, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(open, css.indexOf("}", open));
};
const pxOf = (value: string): number => (value.endsWith("rem") ? Number.parseFloat(value) * 16 : Number.parseFloat(value));

describe("table clearance (CL3)", () => {
  test("the reserved gap above the felt's rim is at least the 6 px visible gap", () => {
    expect(TABLE_CLEARANCE_PX - TABLE_RIM_PX).toBeGreaterThanOrEqual(6);
  });

  test(".tbl's top margin equals TABLE_CLEARANCE_PX", () => {
    const margin = /margin-top:\s*([\d.]+(?:rem|px))/.exec(ruleOf(".tbl"));
    expect(margin, ".tbl declares a margin-top").not.toBeNull();
    expect(pxOf(margin![1]!)).toBe(TABLE_CLEARANCE_PX);
  });

  test("the short-landscape column starts at the top of the grid with no margin (the #206 table-top-at-row-1 rule), until #242 sizes it", () => {
    const open = css.indexOf("[data-table-scene] > .tbl {");
    expect(open, "short-landscape .tbl rule").toBeGreaterThanOrEqual(0);
    const rule = css.slice(open, css.indexOf("}", open));
    expect(rule).toMatch(/grid-row:\s*1 \/ span 3/);
    expect(rule).toMatch(/margin:\s*0;/);
  });

  test("every table cell is the shared .tbl cell, so the clearance applies uniformly (felt, seats, result, talk bubbles, plays-first)", () => {
    for (const cell of [TABLE_BOX_CELL, TABLE_BOX_CELL_BELOW]) expect(cell.split(" ")[0]).toBe("tbl");
  });

  test("the felt's outward rings reach TABLE_RIM_PX beyond the box", () => {
    const rule = ruleOf("[data-felt-surface]");
    const shadow = /box-shadow:([^;]*);/.exec(rule)![1]!;
    // A rim ring is a zero-offset, zero-blur shadow; its spread is how far it reaches. The soft drop shadow is not a ring.
    const rings = [...shadow.matchAll(/(?:^|,)\s*0 0 0 (\d+)px/g)].map((m) => Number(m[1]));
    expect(rings.length).toBeGreaterThan(0);
    expect(Math.max(...rings)).toBe(TABLE_RIM_PX);
  });
});
