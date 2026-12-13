// The writing primer (#150): static copy only. P5 source-read guard and P6 catalogue checks (LLD 7 section 7.2).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { en } from "../i18n/en";

const primerKeys = Object.keys(en).filter((k) => k.startsWith("write.primer"));

describe("writingPrimer source (P5)", () => {
  test("is props-free and reads no game state, view, round, draft or content package", () => {
    const src = readFileSync(new URL("./writingPrimer.tsx", import.meta.url), "utf8");
    expect(src).toContain("export function WritingPrimer()");
    for (const banned of ["useGame", "useGameSession", "view", "round", "draft", "@dc/engine", "@dc/contracts"]) {
      expect([banned, src.includes(banned)]).toEqual([banned, false]);
    }
    // Test the test: the guard catches a read.
    expect("const x = useGame((s) => s.view.round);".includes("useGame")).toBe(true);
  });
});

describe("primer copy (P6)", () => {
  test("the catalogue has the title, three round lines, the list label and exactly three non-empty pairs", () => {
    expect(primerKeys.sort()).toEqual([
      "write.primerJudge", "write.primerPair1", "write.primerPair2", "write.primerPair3", "write.primerPick",
      "write.primerPlay", "write.primerSamples", "write.primerTitle",
    ]);
    for (const k of primerKeys) expect([k, (en as Record<string, string>)[k]!.trim() !== ""]).toEqual([k, true]);
  });
  test("no primer value mentions the pack, family, adult or deck", () => {
    for (const k of primerKeys) expect([k, /pack|family|adult|deck/i.test((en as Record<string, string>)[k]!)]).toEqual([k, false]);
  });
  test("the three pairs are the issue's", () => {
    expect([en["write.primerPair1" as keyof typeof en], en["write.primerPair2" as keyof typeof en], en["write.primerPair3" as keyof typeof en]]).toEqual([
      "Sticky: A melted popsicle", "Overrated: The Mona Lisa", "Dangerous: A slip 'n slide",
    ]);
  });
});
