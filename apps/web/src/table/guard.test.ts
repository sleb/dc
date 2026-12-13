import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// V5 (LLD 7 section 7.1a, the privacy mask): the table reads only the #144 whitelist. `selectTable.ts` is the one place
// that reads the view; no file under table/ names a private field. A source-read guard, with a planted-read negative
// control so a guard that matches nothing fails here.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Names of private or non-whitelisted view fields. */
const FORBIDDEN = [/\.hand\b/, /\bdraft/i, /yourSubmission/, /myVotes/, /powerUsage/, /\.reveal\b/, /cardsLeft/, /writeTarget/, /\.talk\b/, /\.you\.(?!playerId\b)\w+/];
export const violations = (text: string): string[] => FORBIDDEN.filter((re) => re.test(strip(text))).map(String);

describe("table privacy guard (V5)", () => {
  test("negative control: a planted private read is caught", () => {
    expect(violations("const hand = view.you.hand;")).not.toEqual([]);
    expect(violations("const d = state.draft;")).not.toEqual([]);
    expect(violations("round.reveal.map((c) => c.owner)")).not.toEqual([]);
    expect(violations("// view.you.hand in a comment only")).toEqual([]);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toContain("selectTable.ts");
    expect(sources()).toContain("TableScene.tsx");
  });

  test("no non-test file under table/ reads a private or non-whitelisted field", () => {
    for (const file of sources()) expect({ file, found: violations(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, found: [] });
  });

  test("only selectTable.ts and TableScene.tsx import the view contract or the game store", () => {
    for (const file of sources()) {
      const text = strip(readFileSync(join(DIR, file), "utf8"));
      const reads = /@dc\/contracts|game\/GameSession/.test(text);
      expect({ file, reads }).toEqual({ file, reads: file === "selectTable.ts" || file === "TableScene.tsx" });
    }
  });

  test("no scene module may name the matchMedia query or the setting key other than useReducedMotion", () => {
    for (const file of sources()) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect({ file, hit: /prefers-reduced-motion|reduceMotion/.test(text) }).toEqual({ file, hit: file === "useReducedMotion.ts" });
    }
  });
});
