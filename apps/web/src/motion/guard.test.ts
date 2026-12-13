import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// MO9 (LLD 7 section 7.1a, #163): motion reads the #144 whitelist and the viewer's hand ids only. A source-read guard with planted
// negative controls, like `table/guard.test.ts`.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Private view fields, a card's text and owner-adjacent fields. `.reveal` stays banned until 6.7 reads it for the reveal flips. */
const FORBIDDEN = [/\bdraft/i, /yourSubmission/, /myVotes/, /powerUsage/, /\.reveal\b/, /cardsLeft/, /writeTarget/, /\.talk\b/, /\.text\b/, /\.pitch\b/, /\.you\.(?!hand\b|playerId\b)\w+/];
export const violations = (text: string): string[] => FORBIDDEN.filter((re) => re.test(strip(text))).map(String);
export const readsHand = (text: string): boolean => /\.hand\b/.test(strip(text));
export const importsSession = (text: string): boolean => /game\/GameSession/.test(strip(text));
export const namesMedia = (text: string): boolean => /prefers-reduced-motion|reduceMotion|matchMedia/.test(text);

describe("motion source guard (MO9)", () => {
  test("negative control: planted private reads, a session import and a media query are caught; comments are not", () => {
    expect(violations("view.round.green.text")).not.toEqual([]);
    expect(violations("view.round.reveal")).not.toEqual([]);
    expect(violations("state.draft")).not.toEqual([]);
    expect(violations("view.you.yourSubmission")).not.toEqual([]);
    expect(violations("view.you.hand.map((c) => c.id) + view.you.playerId")).toEqual([]);
    expect(violations("// view.round.green.text")).toEqual([]);
    expect(readsHand("view.you.hand")).toBe(true);
    expect(importsSession('import { useGame } from "../game/GameSession";')).toBe(true);
    expect(namesMedia('matchMedia("(prefers-reduced-motion: reduce)")')).toBe(true);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toEqual(expect.arrayContaining(["plan.ts", "queue.ts", "stage.ts", "useMotion.ts"]));
  });

  test("no motion file names a private field, a card text or .reveal", () => {
    for (const file of sources()) expect({ file, found: violations(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, found: [] });
  });

  test("only plan.ts reads the hand (ids), only the driver imports GameSession, only useReducedMotion names the media query", () => {
    for (const file of sources()) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect({ file, hand: readsHand(text) }).toEqual({ file, hand: file === "plan.ts" });
      expect({ file, session: importsSession(text) }).toEqual({ file, session: file === "useMotion.ts" });
      expect({ file, media: namesMedia(text) }).toEqual({ file, media: false });
    }
  });
});
