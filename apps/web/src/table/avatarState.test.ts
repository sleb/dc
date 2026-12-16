import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pid, tableView, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import * as avatarState from "./avatarState";
import { selectTable } from "./selectTable";

// A3/A4 (LLD 7 section 7.1a, #180): the pure avatar expression and one-shot mapping. It reads only public table fields from
// the fixtures, winning from a `players[].score` rise (never `winnerId`), talk from the emote string the seat passes, and it
// plays nothing on the first or an equal view. Reduced motion keeps the still expression but forces a still frame and no shot.
type Snapshot = {
  judgeId: string | null;
  seats: Array<{ id: string; status: string; isJudge: boolean; played: boolean; score: number; gone: boolean; emote: string | null }>;
};
const tableOf = (o: TableViewOptions): Snapshot => {
  const model = selectTable(tableViewOf(o))!;
  return {
    judgeId: model.judgeId,
    seats: model.seats.map((s) => ({
      id: s.id, status: s.status, isJudge: s.isJudge, played: s.played, score: s.score,
      gone: s.departure !== null || s.status === "left" || s.status === "removed", emote: s.talk,
    })),
  };
};
const seat = (o: Partial<Snapshot["seats"][number]> = {}) => ({
  id: pid(0), status: "active", isJudge: false, played: false, score: 0, gone: false, emote: null, ...o,
});

describe("avatar expressions (A3)", () => {
  test("default neutral; writing or judging thinks; departed is sad; an emote overrides while set; a score rise is happy", () => {
    const plain = { status: "active", isJudge: false, gone: false };
    expect(avatarState.expressionFor(plain, null)).toBe("neutral");
    expect(avatarState.expressionFor({ ...plain, status: "writing" }, null)).toBe("thinking");
    expect(avatarState.expressionFor({ ...plain, isJudge: true }, null)).toBe("thinking");
    expect(avatarState.expressionFor({ ...plain, status: "left", gone: true }, null)).toBe("sad");
    expect(avatarState.expressionFor({ ...plain, isJudge: true }, "Nice")).toBe("surprised");
    expect(avatarState.expressionFor(plain, null, true)).toBe("happy");
  });

  test("avatarState.ts names no winnerId and no talk identifier", () => {
    const source = readFileSync(new URL("./avatarState.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/winnerId/);
    expect(source).not.toMatch(/\btalk\b/);
    expect(source).not.toMatch(/@dc\/contracts|game\/GameSession/);
  });
});

describe("avatar one-shots from public fixture transitions (A3)", () => {
  const shots = (prev: Snapshot | null, next: Snapshot) => avatarState.oneShotsFor(prev, next);

  test("the first view and an equal view play nothing", () => {
    const first = tableOf({ n: 4, phase: "LOBBY" });
    for (const id of Object.values(shots(null, first))) expect(id).toBeNull();
    for (const id of Object.values(shots(first, first))) expect(id).toBeNull();
  });

  test("a join and a departure play join and leave", () => {
    const lobby3 = tableOf({ n: 3, phase: "LOBBY" });
    const lobby4 = tableOf({ n: 4, phase: "LOBBY" });
    expect(shots(lobby3, lobby4)[pid(3)]).toBe("join");
    const playing = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING" });
    const left = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", departed: [3] });
    expect(shots(playing, left)[pid(3)]).toBe("leave");
  });

  test("a new submitter plays submit; a new judge plays judge", () => {
    const before = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const after = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    expect(shots(before, after)[pid(2)]).toBe("submit");
    const lobby = tableOf({ n: 4, phase: "LOBBY" });
    const playing = tableOf({ n: 4, phase: "PLAYING", roundPhase: "JUDGING", played: [] });
    expect(shots(lobby, playing)[pid(1)]).toBe("judge");
  });

  test("a score rise plays score and a new emote plays emote; a winnerId with no score rise does not", () => {
    const before = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const risen = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], scores: { 1: 9 } });
    expect(shots(before, risen)[pid(1)]).toBe("score");
    const talk = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], talk: { 2: "Nice" } });
    expect(shots(before, talk)[pid(2)]).toBe("emote");
    const cleared = tableOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], talk: { 2: null } });
    expect(shots(talk, cleared)[pid(2)]).toBeNull();
    // FINISHED carries winnerId = pid(0) in the fixture, but its score does not rise from the previous view: no score shot.
    const ended = tableOf({ n: 5, phase: "FINISHED" });
    expect(shots(before, ended)[pid(0)]).toBeNull();
  });

  test("talk overrides the expression while set and the view's own clear restores it; no timer is consulted", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const talk = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], talk: { 1: "Ha!" } });
    const states = avatarState.avatarStatesFor(before, talk, false);
    expect(states.get(pid(1))).toEqual({ expression: "surprised", oneShot: "emote", loop: "idle" });
    const cleared = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], talk: { 1: null } });
    const after = avatarState.avatarStatesFor(talk, cleared, false);
    expect(after.get(pid(1))!.expression).toBe("thinking");
    expect(after.get(pid(1))!.oneShot).toBeNull();
  });

  test("a score rise sets the happy expression and the score shot, and no winnerId is read", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const risen = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], scores: { 2: 9 } });
    const states = avatarState.avatarStatesFor(before, risen, false);
    expect(states.get(pid(2))).toEqual({ expression: "happy", oneShot: "score", loop: "idle" });
  });

  test("reduced motion forces still frames and omits every one-shot, idle loops and one-shots alike", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const next = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 1: "Nice" } });
    const states = avatarState.avatarStatesFor(before, next, true);
    for (const state of states.values()) {
      expect(state.loop).toBe("still");
      expect(state.oneShot).toBeNull();
    }
    expect(states.get(pid(1))!.expression).toBe("surprised");
    expect(states.get(pid(2))!.expression).toBe("neutral");
  });

  test("the fixture helper keeps the id set stable for the tests", () => {
    expect(tableOf({ n: 3, phase: "LOBBY" }).seats.map((s) => s.id)).toEqual([pid(0), pid(1), pid(2)]);
    expect(tableView({ n: 3, phase: "LOBBY" }).view).not.toBeNull();
  });
});
