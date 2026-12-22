import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TABLE_BOX_PX } from "./box";
import { MEASURED_1280x720, MEASURED_390x844, MEASURED_844x390, SCENE_BAND_PX, SHORT_VIEWPORT_H, TABLE_BOX_CELL, TABLE_BOX_CELL_BELOW, TABLE_CLEARANCE_PX, TABLE_RIM_PX, TABLE_SHORT_SCALE } from "./slots";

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

  // #242 (LLD 7 section 7.1a Layout): in short landscape the 360 px layout box is painted at a uniform scale so the felt, its
  // 6 px rim and the 12 px clearance under the 44 px band fit the 390 px viewport; the layout footprint is trimmed to match.
  describe("short-landscape column sizing and band span (SL5)", () => {
    const shortTbl = (source: string): string => {
      const open = source.indexOf("[data-table-scene] > .tbl {");
      return open < 0 ? "" : source.slice(open, source.indexOf("}", open));
    };
    const slotRule = (source: string): string => {
      const open = source.indexOf("[data-table-scene] > [data-scene-header] > [data-scene-header-slot] {");
      return open < 0 ? "" : source.slice(open, source.indexOf("}", open));
    };
    const problems = (source: string): string[] => {
      const p: string[] = [];
      const band = SCENE_BAND_PX;
      const viewportH = SHORT_VIEWPORT_H;
      const scale = TABLE_SHORT_SCALE;
      const box = TABLE_BOX_PX.column.h;
      const tbl = shortTbl(source);
      if (tbl === "") return ["short-landscape .tbl rule"];
      const m = /margin:\s*(-?[\d.]+)rem\s+0\s+(-?[\d.]+)rem\s*;/.exec(tbl);
      if (m === null) p.push("margin shorthand top 0 bottom");
      else {
        if (Math.abs(Number(m[1]) * 16 - (band + TABLE_CLEARANCE_PX)) > 0.01) p.push("top margin is band plus clearance");
        if (Math.abs(Number(m[2]) * 16 + box * (1 - scale)) > 0.5) p.push("bottom margin trims the scaled footprint");
      }
      const sc = /(?:^|[\s;{])scale:\s*([\d.]+)\s*;/.exec(tbl);
      if (sc === null) p.push("scale declared");
      else {
        if (Number(sc[1]) !== scale) p.push("scale equals TABLE_SHORT_SCALE");
        if (Math.abs(Number(sc[1]) * box - (viewportH - band - TABLE_CLEARANCE_PX - TABLE_RIM_PX)) > 0.5) p.push("painted box is the 328 px under the band");
      }
      if (!/transform-origin:\s*top\s*;/.test(tbl)) p.push("scaled about the top");
      const slot = slotRule(source);
      if (slot === "") p.push("header slot rule");
      else {
        if (!/order:\s*-1\s*;/.test(slot)) p.push("slot order -1");
        const mr = /margin-right:\s*-([\d.]+)rem\s*;/.exec(slot);
        // The 22.5 rem column plus the scene's `landscape:pr-4` (read from TableScene.tsx).
        const pr = /landscape:pr-4/.test(readFileSync(new URL("./TableScene.tsx", import.meta.url), "utf8")) ? 1 : 0;
        if (mr === null || Math.abs(Number(mr[1]) - (TABLE_BOX_PX.column.w / 16 + pr)) > 0.001) p.push("slot margin-right is column plus scene padding");
      }
      return p;
    };

    test("the .tbl rule sizes the 328 px column and the header slot spans both", () => {
      expect(problems(css)).toEqual([]);
    });

    test("planted controls: scale 1, a 0.75rem top margin, a lost order and a column-only margin each fail", () => {
      expect(problems(css.replace(/(\[data-table-scene\] > \.tbl \{[^}]*?)scale:\s*[\d.]+/, "$1scale: 1"))).not.toEqual([]);
      expect(problems(css.replace(/(\[data-table-scene\] > \.tbl \{[^}]*?)margin:\s*[\d.]+rem/, "$1margin: 0.75rem"))).toContain("top margin is band plus clearance");
      expect(problems(css.replace(/(\[data-scene-header-slot\] \{[^}]*?)order:\s*-1;/, "$1"))).toContain("slot order -1");
      expect(problems(css.replace(/margin-right:\s*-23\.5rem/, "margin-right: -22.5rem"))).toContain("slot margin-right is column plus scene padding");
      expect(problems(css.replace(/(\[data-table-scene\] > \.tbl \{[^}]*?)scale:\s*[\d.]+/, "$1scale: .95"))).toContain("painted box is the 328 px under the band");
    });

    test("the constants: band 44, viewport 390, scale .911 and the measured 844x390 column", () => {
      expect(SCENE_BAND_PX).toBe(44);
      expect(SCENE_BAND_PX + 44, "the 44 px bar plus the band is the measured header cell").toBe(MEASURED_1280x720.header);
      expect(SCENE_BAND_PX + 44).toBe(MEASURED_390x844.header);
      expect(SHORT_VIEWPORT_H).toBe(390);
      expect(TABLE_SHORT_SCALE).toBe(0.911);
      expect(MEASURED_844x390).toEqual({ tableTop: 56, tableBottom: 384, viewportH: 390 });
      expect<number>(MEASURED_844x390.tableTop, "table top is the band plus the clearance").toBe(SCENE_BAND_PX + TABLE_CLEARANCE_PX);
      expect<number>(MEASURED_844x390.viewportH).toBe(SHORT_VIEWPORT_H);
      expect(Math.abs(MEASURED_844x390.tableTop + TABLE_BOX_PX.column.h * TABLE_SHORT_SCALE - MEASURED_844x390.tableBottom), "the scaled box ends at the measured bottom, within a pixel").toBeLessThan(1);
    });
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
