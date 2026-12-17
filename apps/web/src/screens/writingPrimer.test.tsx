// The writing primer (#150): static copy only. P5 source-read guard and P6 catalogue checks (LLD 7 section 7.2).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LAZY_COPY } from "../i18n/lazyCopy";

const primerKeys = Object.keys(LAZY_COPY).filter((k) => k.startsWith("write.primer"));

// Imports and reads, not bare words: hooks, the two packages, `.view` / `.round` member access and `draft` as an identifier.
const READS = /\b(?:useGame|useGameSession)\b|@dc\/(?:engine|contracts)|\.(?:view|round)\b|\bround\.green\b|\bdraft\b/u;

describe("writingPrimer source (P5)", () => {
  test("is props-free and reads no game state, view, round, draft or content package", () => {
    const src = readFileSync(new URL("./writingPrimer.tsx", import.meta.url), "utf8");
    expect(src).toContain("export function WritingPrimer()");
    expect(src.match(READS)).toBeNull();
    // Test the test: the guard catches each kind of read, and the mutation of reading round.green.
    for (const read of ["const x = useGame((s) => s.view.round);", "useGameSession()", 'import { x } from "@dc/engine";', 'import { y } from "@dc/contracts";', "const g = round.green;", "const d = draft;", "v.view"]) {
      expect([read, READS.test(read)]).toEqual([read, true]);
    }
    expect(READS.test("<p>{t('write.primerTitle')}</p> // a round of the game")).toBe(false);
  });
});

describe("primer copy (P6)", () => {
  test("the catalogue has the title, three round lines, the list label and exactly three non-empty pairs", () => {
    expect(primerKeys.sort()).toEqual([
      "write.primerJudge", "write.primerPair1", "write.primerPair2", "write.primerPair3", "write.primerPick",
      "write.primerPlay", "write.primerSamples", "write.primerTitle",
    ]);
    for (const k of primerKeys) expect([k, (LAZY_COPY as Record<string, string>)[k]!.trim() !== ""]).toEqual([k, true]);
  });
  test("no primer value mentions the pack, family, adult or deck", () => {
    for (const k of primerKeys) expect([k, /pack|family|adult|deck/i.test((LAZY_COPY as Record<string, string>)[k]!)]).toEqual([k, false]);
  });
  test("the three pairs are the issue's", () => {
    expect([LAZY_COPY["write.primerPair1" as keyof typeof LAZY_COPY], LAZY_COPY["write.primerPair2" as keyof typeof LAZY_COPY], LAZY_COPY["write.primerPair3" as keyof typeof LAZY_COPY]]).toEqual([
      "Sticky: A melted popsicle", "Overrated: The Mona Lisa", "Dangerous: A slip 'n slide",
    ]);
  });
});
