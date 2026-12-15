import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// MO9 (LLD 7 section 7.1a, #163): motion reads the #144 whitelist and the viewer's hand ids only. A source-read guard with planted
// negative controls, like `table/guard.test.ts`.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Private view fields, a card's text and owner-adjacent fields. `round.reveal` ids and `round.submittedBy` are public (6.7);
 * a reveal card's text is not read here. */
const FORBIDDEN = [/\bdraft/i, /yourSubmission/, /myVotes/, /powerUsage/, /cardsLeft/, /writeTarget/, /\.text\b/, /\.pitch\b/, /\.you\.(?!hand\b|playerId\b)\w+/];
export const violations = (text: string): string[] => FORBIDDEN.filter((re) => re.test(strip(text))).map(String);
export const readsHand = (text: string): boolean => /\.hand\b/.test(strip(text));
export const readsReveal = (text: string): boolean => /\.reveal\b|\.submittedBy\b/.test(strip(text));
/** #168: the talk bubble reads players[].talk, but only plan.ts may name it. */
export const readsTalk = (text: string): boolean => /\.talk\b/.test(strip(text));
export const importsSession = (text: string): boolean => /game\/GameSession/.test(strip(text));
export const namesMedia = (text: string): boolean => /prefers-reduced-motion|reduceMotion|matchMedia/.test(text);
/** A6 (#166): motion never moves focus: no `.focus(`, no `activeElement` and no focus helper (WC12). */
export const namesFocus = (text: string): boolean => /\.focus\s*\(|\bactiveElement\b|game\/focus|focusScreen|focus\.ts/.test(strip(text));

describe("motion source guard (MO9)", () => {
  test("negative control: planted private reads, a session import and a media query are caught; comments are not", () => {
    expect(violations("view.round.green.text")).not.toEqual([]);
    expect(violations("view.round.reveal[0].text")).not.toEqual([]);
    expect(violations("state.draft")).not.toEqual([]);
    expect(violations("view.you.yourSubmission")).not.toEqual([]);
    expect(violations("view.you.hand.map((c) => c.id) + view.you.playerId")).toEqual([]);
    expect(violations("// view.round.green.text")).toEqual([]);
    // Public since 6.7: the reveal's ids and order, and who has played, are readable; its text still is not.
    expect(violations("view.round.reveal.map((c) => c.submissionId)")).toEqual([]);
    expect(violations("view.round.submittedBy")).toEqual([]);
    // #168: talk is a public live field; only plan.ts may name it (pinned below).
    expect(violations("p.talk")).toEqual([]);
    expect(readsTalk("p.talk")).toBe(true);
    expect(readsTalk("// p.talk in a comment")).toBe(false);
    expect(readsHand("view.you.hand")).toBe(true);
    expect(readsReveal("round.reveal.map((c) => c.submissionId)")).toBe(true);
    expect(readsReveal("round.submittedBy")).toBe(true);
    expect(readsReveal('"[data-pool-card]"')).toBe(false);
    expect(importsSession('import { useGame } from "../game/GameSession";')).toBe(true);
    expect(namesMedia('matchMedia("(prefers-reduced-motion: reduce)")')).toBe(true);
    // A6: a planted focus move, an active-element read and a focus-helper import are each caught; a comment is not.
    expect(namesFocus("el.focus({ preventScroll: true })")).toBe(true);
    expect(namesFocus("document.activeElement")).toBe(true);
    expect(namesFocus('import { focusScreenHeading } from "../game/focus";')).toBe(true);
    expect(namesFocus("// never call focus here")).toBe(false);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toEqual(expect.arrayContaining(["plan.ts", "queue.ts", "stage.ts", "useMotion.ts"]));
  });

  test("no motion file names a private field, a card text or a pitch", () => {
    for (const file of sources()) expect({ file, found: violations(readFileSync(join(DIR, file), "utf8")) }).toEqual({ file, found: [] });
  });

  test("only plan.ts reads the hand, the reveal and talk; only the driver imports GameSession, only useReducedMotion names the media query", () => {
    for (const file of sources()) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect({ file, hand: readsHand(text) }).toEqual({ file, hand: file === "plan.ts" });
      expect({ file, reveal: readsReveal(text) }).toEqual({ file, reveal: file === "plan.ts" });
      expect({ file, talk: readsTalk(text) }).toEqual({ file, talk: file === "plan.ts" });
      expect({ file, session: importsSession(text) }).toEqual({ file, session: file === "useMotion.ts" });
      expect({ file, media: namesMedia(text) }).toEqual({ file, media: false });
      expect({ file, focus: namesFocus(text) }).toEqual({ file, focus: false });
    }
  });
});
