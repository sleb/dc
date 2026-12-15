import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// V5 (LLD 7 section 7.1a, the privacy mask): the table reads only the #144 whitelist. `selectTable.ts` is the one place
// that reads the view; no file under table/ names a private field. A source-read guard, with a planted-read negative
// control so a guard that matches nothing fails here.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Names of private or non-whitelisted view fields. `round.reveal` is public at judging (6.7) and read by `selectTable.ts` alone.
 *  `you.turn` is the one own field the table reads (6.8, the sit-out seat); `awards` and `winnerId` are the Over screen's, never the felt's.
 *  #168: `players[].talk` is public live data (LLD 2 section 4.2) and only `selectTable.ts`, the approved seat reader, may name it. */
const FORBIDDEN = [/\.hand\b/, /\bdraft/i, /yourSubmission/, /myVotes/, /powerUsage/, /cardsLeft/, /writeTarget/, /\.awards\b/, /\.winnerId\b/, /\.you\.(?!playerId\b|turn\b)\w+/];
const TALK = /\.talk\b/;
export const violations = (text: string, file = "selectTable.ts"): string[] =>
  [...FORBIDDEN, ...(file === "selectTable.ts" ? [] : [TALK])].filter((re) => re.test(strip(text))).map(String);
export const readsReveal = (text: string): boolean => /\.reveal\b/.test(strip(text));
export const readsTalk = (text: string): boolean => TALK.test(strip(text));

describe("table privacy guard (V5)", () => {
  test("negative control: a planted private read is caught; the public reveal is not a private field", () => {
    expect(violations("const hand = view.you.hand;")).not.toEqual([]);
    expect(violations("const d = state.draft;")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.text")).not.toEqual([]);
    expect(violations("// view.you.hand in a comment only")).toEqual([]);
    expect(violations("round.reveal.map((c) => c.text)")).toEqual([]);
    expect(violations("view.you.turn")).toEqual([]);
    expect(violations("view.you.playerId")).toEqual([]);
    // #168: talk is allowed only in the approved seat reader; a planted private read is still caught there and elsewhere.
    expect(violations("view.players[0].talk")).toEqual([]);
    expect(violations("view.players[0].talk", "Seat.tsx")).not.toEqual([]);
    expect(violations("view.players[0].talk", "TableScene.tsx")).not.toEqual([]);
    expect(readsTalk("p.talk")).toBe(true);
    expect(readsTalk("// p.talk in a comment")).toBe(false);
    expect(violations("const hand = view.you.hand;", "Seat.tsx")).not.toEqual([]);
    expect(violations("const d = state.draft;", "selectTable.ts")).not.toEqual([]);
    // The felt never reads the Over screen's fields (V10, 6.8).
    expect(violations("view.awards.podium")).not.toEqual([]);
    expect(violations("view.winnerId")).not.toEqual([]);
    expect(readsReveal("round.reveal.map((c) => c.submissionId)")).toBe(true);
    expect(readsReveal("[data-pool-card]")).toBe(false);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toContain("selectTable.ts");
    expect(sources()).toContain("TableScene.tsx");
  });

  test("no non-test file under table/ reads a private or non-whitelisted field", () => {
    for (const file of sources()) expect({ file, found: violations(readFileSync(join(DIR, file), "utf8"), file) }).toEqual({ file, found: [] });
  });

  test("only selectTable.ts, the approved seat reader, names players[].talk", () => {
    for (const file of sources()) expect({ file, talk: readsTalk(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, talk: file === "selectTable.ts" });
  });

  test("only selectTable.ts and TableScene.tsx import the view, and only Pool.tsx also reads the round-doc store", () => {
    for (const file of sources()) {
      const text = strip(readFileSync(join(DIR, file), "utf8"));
      const reads = /@dc\/contracts|game\/GameSession/.test(text);
      expect({ file, reads }).toEqual({ file, reads: file === "selectTable.ts" || file === "TableScene.tsx" || file === "Pool.tsx" });
    }
    // The pool's own file never imports the view contract: its card list arrives as props, and it reads only `rounds/{resolved}`.
    const pool = strip(readFileSync(join(DIR, "Pool.tsx"), "utf8"));
    expect(pool).toMatch(/useGame/);
    expect(pool).not.toMatch(/@dc\/contracts/);
  });

  test("only selectTable.ts reads the public reveal, and it reaches the pool as text only", () => {
    for (const file of sources()) expect({ file, reveal: readsReveal(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, reveal: file === "selectTable.ts" });
  });

  test("no scene module may name the matchMedia query or the setting key other than useReducedMotion", () => {
    for (const file of sources()) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect({ file, hit: /prefers-reduced-motion|reduceMotion/.test(text) }).toEqual({ file, hit: file === "useReducedMotion.ts" });
    }
  });
});
