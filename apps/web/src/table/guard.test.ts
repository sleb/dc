import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// V5 (LLD 7 section 7.1a, the privacy mask): the table reads only the #144 whitelist. `selectTable.ts` is the one place
// that reads the view; no file under table/ names a private field. #238: `you.yourSubmission.cardId` is the one own-card read
// and only in `selectTable.ts`; every other `yourSubmission` read (text, pitch, destructuring, other files) is caught. A
// source-read guard, with a planted-read negative control so a guard that matches nothing fails here.
const DIR = new URL(".", import.meta.url).pathname;
const sources = () => readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** Names of private or non-whitelisted view fields. `round.reveal` is public at judging (6.7) and read by `selectTable.ts` alone.
 *  `you.turn` is the one own field the table reads (6.8, the sit-out seat); `awards` stays the Over screen's, never the table's.
 *  #192: `winnerId` is the over result's, read only in `selectTable.ts` and projected to the result scene as names/rows.
 *  #168: `players[].talk` is public live data (LLD 2 section 4.2). A `.talk` view read is allowed only in `selectTable.ts`;
 *  the `talk` identifier (including destructuring) is allowed only in `selectTable.ts` and the approved SeatModel consumers
 *  `seatCaption.ts` and `Seat.tsx`. The file argument is required: there is no silent default allowance. */
const FORBIDDEN = [/\.hand\b/, /\bdraft/i, /myVotes/, /powerUsage/, /cardsLeft/, /writeTarget/, /\.awards\b/, /\.you\.(?!playerId\b|turn\b|yourSubmission\b|roomCode\b)\w+/];
const YOUR_SUBMISSION = /yourSubmission/;
// #232: room-code reads (own-only `you.roomCode`, host-panel `host.roomCode`) are allowed only in selectTable.ts, which
// projects it into the model, and the pure label model in slots.ts; every other room-code identifier or word, including
// destructuring and bracket reads, is caught outside those files, except the projected `model.roomCode`/`label.roomCode`
// in TableScene.tsx.
const ROOM_CODE_WORD = /\broomCode\b/;
const ROOM_CODE_FILES = new Set(["selectTable.ts", "slots.ts"]);
const OWN_CARD_ID = /yourSubmission\??\.cardId\b/g;
const leaksOwnSubmission = (text: string, file: string): boolean => {
  if (file !== "selectTable.ts") return YOUR_SUBMISSION.test(text);
  return YOUR_SUBMISSION.test(text.replace(OWN_CARD_ID, ""));
};
const VIEW_TALK = /\.talk\b/;
const TALK_WORD = /\btalk\b/;
const VIEW_WINNER = /\.winnerId\b/;
export const SEAT_MODEL_TALK_FILES = new Set(["selectTable.ts", "seatCaption.ts", "Seat.tsx", "TalkBubbles.tsx"]);
export const violations = (text: string, file: string): string[] => {
  if (typeof file !== "string" || file === "") throw new Error("violations requires an explicit file name");
  const clean = strip(text);
  const found = FORBIDDEN.filter((re) => re.test(clean)).map(String);
  if (leaksOwnSubmission(clean, file)) found.push(String(YOUR_SUBMISSION));
  if (!ROOM_CODE_FILES.has(file)) {
    const roomCodeText = file === "TableScene.tsx" ? clean.replace(/\b(?:model|label)\.roomCode\b/g, "") : clean;
    if (ROOM_CODE_WORD.test(roomCodeText)) found.push(String(ROOM_CODE_WORD));
  }
  if (file !== "selectTable.ts" && VIEW_TALK.test(clean)) found.push(String(VIEW_TALK));
  if (!SEAT_MODEL_TALK_FILES.has(file) && TALK_WORD.test(clean)) found.push(String(TALK_WORD));
  // #226: TableScene reads roundDoc.winnerId (the resolved round doc's own field, as `resultDoc?.winnerId`) as the tile
  // fallback; it never imports the view contract (checked below), and a planted `view.winnerId` read is still caught.
  const winnerText = file === "TableScene.tsx" ? clean.replace(/\bresultDoc\??\.winnerId\b/g, "") : clean;
  if (file !== "selectTable.ts" && VIEW_WINNER.test(winnerText)) found.push(String(VIEW_WINNER));
  return found;
};
export const readsReveal = (text: string): boolean => /\.reveal\b/.test(strip(text));
export const readsViewTalk = (text: string): boolean => VIEW_TALK.test(strip(text));
export const mentionsTalk = (text: string): boolean => TALK_WORD.test(strip(text));

describe("table privacy guard (V5)", () => {
  test("negative control: a planted private read is caught; the public reveal is not a private field", () => {
    expect(violations("const hand = view.you.hand;", "selectTable.ts")).not.toEqual([]);
    expect(violations("const d = state.draft;", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.text", "selectTable.ts")).not.toEqual([]);
    expect(violations("// view.you.hand in a comment only", "selectTable.ts")).toEqual([]);
    expect(violations("round.reveal.map((c) => c.text)", "selectTable.ts")).toEqual([]);
    expect(violations("view.you.turn", "selectTable.ts")).toEqual([]);
    expect(violations("view.you.playerId", "selectTable.ts")).toEqual([]);
    // #232: roomCode is read only in selectTable.ts, from the viewer or host panel; elsewhere and private reads still fail.
    expect(violations("view.you.roomCode", "selectTable.ts")).toEqual([]);
    expect(violations("view.host.roomCode", "selectTable.ts")).toEqual([]);
    expect(violations("const { roomCode } = view.you;", "selectTable.ts")).toEqual([]);
    expect(violations("const { roomCode: code } = view.host;", "selectTable.ts")).toEqual([]);
    expect(violations("view.you.roomCode", "TableScene.tsx")).not.toEqual([]);
    expect(violations("view.host.roomCode", "Pool.tsx")).not.toEqual([]);
    expect(violations("const roomCode = view.you.roomCode;", "TableScene.tsx")).not.toEqual([]);
    // #232 review: destructuring and bracket reads outside selectTable.ts are caught too, including alias destructuring.
    expect(violations("const { roomCode } = view.you;", "TableScene.tsx")).not.toEqual([]);
    expect(violations("const { roomCode } = view.host;", "Pool.tsx")).not.toEqual([]);
    expect(violations("const { roomCode: code } = view.you;", "TableScene.tsx")).not.toEqual([]);
    expect(violations('const code = view.you["roomCode"];', "TableScene.tsx")).not.toEqual([]);
    expect(violations("const code = view.host?.['roomCode'];", "Pool.tsx")).not.toEqual([]);
    expect(violations("const code = model.roomCode;", "TableScene.tsx")).toEqual([]);
    expect(violations("const code = label.roomCode;", "TableScene.tsx")).toEqual([]);
    expect(violations("centreLabelOf(base, seats, roomCode, false)", "slots.ts")).toEqual([]);
    expect(violations("// const { roomCode } = view.you in a comment only", "TableScene.tsx")).toEqual([]);
    expect(violations("view.you.hand", "selectTable.ts")).not.toEqual([]);
    // #168: view `.talk` is allowed only in selectTable.ts; a planted private read is still caught there and elsewhere.
    expect(violations("view.players[0].talk", "selectTable.ts")).toEqual([]);
    expect(violations("view.players[0].talk", "Seat.tsx")).not.toEqual([]);
    expect(violations("view.players[0].talk", "TableScene.tsx")).not.toEqual([]);
    // A destructuring or bare `talk` identifier is caught outside the approved SeatModel consumers, including in a non-approved table file.
    expect(violations("const { talk } = view.players[0];", "TableScene.tsx")).not.toEqual([]);
    expect(violations("const { talk } = view.players[0];", "Pool.tsx")).not.toEqual([]);
    expect(violations("const { talk: emote } = view.players[0];", "TableScene.tsx")).not.toEqual([]);
    expect(violations("const { talk } = seat;", "seatCaption.ts")).toEqual([]);
    expect(violations("const { talk } = seat;", "Seat.tsx")).toEqual([]);
    expect(violations("const { talk } = seat;", "TableScene.tsx")).not.toEqual([]);
    expect(violations("const { talk } = seat;", "selectTable.ts")).toEqual([]);
    // The file argument has no default allowance: omitting it is an error, not a silent pass.
    expect(() => violations("view.players[0].talk" as string, undefined as unknown as string)).toThrow();
    expect(readsViewTalk("p.talk")).toBe(true);
    expect(readsViewTalk("// p.talk in a comment")).toBe(false);
    expect(mentionsTalk("const { talk } = seat;")).toBe(true);
    expect(mentionsTalk("// const { talk } = seat;")).toBe(false);
    expect(violations("const hand = view.you.hand;", "Seat.tsx")).not.toEqual([]);
    expect(violations("const d = state.draft;", "selectTable.ts")).not.toEqual([]);
    // #238: you.yourSubmission is read only in selectTable.ts and only its cardId; direct reads elsewhere and text/pitch are caught.
    expect(violations("view.you.yourSubmission.cardId", "selectTable.ts")).toEqual([]);
    expect(violations("view.you.yourSubmission?.cardId", "selectTable.ts")).toEqual([]);
    expect(violations("view.you.yourSubmission", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.text", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.pitch", "selectTable.ts")).not.toEqual([]);
    expect(violations("const { yourSubmission } = view.you;", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.you.hand", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.cardId", "Pool.tsx")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.cardId", "TableScene.tsx")).not.toEqual([]);
    expect(violations("view.you.yourSubmission.text", "Pool.tsx")).not.toEqual([]);
    // #192: awards stay the Over screen's; view.winnerId is read only in selectTable.ts; the resolved round doc's
    // resultDoc?.winnerId is allowed only in TableScene.tsx, never as view.winnerId or in Pool/ResultScene.
    expect(violations("view.awards.podium", "selectTable.ts")).not.toEqual([]);
    expect(violations("view.awards.podium", "ResultScene.tsx")).not.toEqual([]);
    expect(violations("view.winnerId", "selectTable.ts")).toEqual([]);
    expect(violations("view.winnerId", "ResultScene.tsx")).not.toEqual([]);
    expect(violations("const w = resultDoc?.winnerId;", "TableScene.tsx")).toEqual([]);
    expect(violations("view.winnerId", "TableScene.tsx")).not.toEqual([]);
    expect(violations("view.winnerId", "Pool.tsx")).not.toEqual([]);
    expect(violations("view.winnerId", "ResultScene.tsx")).not.toEqual([]);
    expect(violations("doc.winnerId", "Pool.tsx")).not.toEqual([]);
    expect(readsReveal("round.reveal.map((c) => c.submissionId)")).toBe(true);
    expect(readsReveal("[data-pool-card]")).toBe(false);
  });

  test("the guard has sources to read", () => {
    expect(sources()).toContain("selectTable.ts");
    expect(sources()).toContain("TableScene.tsx");
    expect(sources()).toContain("ResultScene.tsx");
  });

  test("no non-test file under table/ reads a private or non-whitelisted field", () => {
    for (const file of sources()) expect({ file, found: violations(readFileSync(join(DIR, file), "utf8"), file) }).toEqual({ file, found: [] });
  });

  test("only selectTable.ts names view `.talk`; talk identifiers only in the approved SeatModel consumers", () => {
    for (const file of sources()) {
      const text = readFileSync(join(DIR, file), "utf8");
      expect({ file, viewTalk: readsViewTalk(text) }).toEqual({ file, viewTalk: file === "selectTable.ts" });
      expect({ file, talk: mentionsTalk(text) }).toEqual({ file, talk: SEAT_MODEL_TALK_FILES.has(file) });
    }
  });

  test("only selectTable.ts imports the view; only TableScene.tsx and ResultScene.tsx read the game store", () => {
    for (const file of sources()) {
      const text = strip(readFileSync(join(DIR, file), "utf8"));
      expect({ file, view: /@dc\/contracts/.test(text) }).toEqual({ file, view: file === "selectTable.ts" });
      expect({ file, store: /game\/GameSession/.test(text) }).toEqual({ file, store: file === "TableScene.tsx" || file === "ResultScene.tsx" });
    }
    // Pool is a pure prop view (no store); Pool and ResultScene never import the view contract. TableScene.tsx and
    // ResultScene.tsx read the game store only for `rounds/{resolved}` (TableScene the live result frame/seat states,
    // ResultScene the over winning card and owner).
    for (const file of ["Pool.tsx", "ResultScene.tsx"]) {
      const text = strip(readFileSync(join(DIR, file), "utf8"));
      expect({ file, view: /@dc\/contracts/.test(text) }).toEqual({ file, view: false });
    }
    expect(strip(readFileSync(join(DIR, "ResultScene.tsx"), "utf8"))).toContain("useGame");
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
