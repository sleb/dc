import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pid, tableView, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import * as avatarState from "./avatarState";
import { selectTable } from "./selectTable";

// A3/A4 (LLD 7 section 7.1a, #180, #181): the pure avatar expression, one-shot, pose and waiting-timing mapping. It reads
// only public table fields from the fixtures, winning from a `players[].score` rise (never `winnerId`), talk from the emote
// string the seat passes, and runs its waiting clock on an injected `now` and per-seat first-sighting map.
type SnapshotSeat = { id: string; status: string; isJudge: boolean; played: boolean; score: number; gone: boolean; emote: string | null };
type Snapshot = { base: string; judgeId: string | null; seats: SnapshotSeat[] };
const tableOf = (o: TableViewOptions): Snapshot => {
  const model = selectTable(tableViewOf(o))!;
  return {
    base: model.base,
    judgeId: model.judgeId,
    seats: model.seats.map((s) => ({
      id: s.id, status: s.status, isJudge: s.isJudge, played: s.played, score: s.score,
      gone: s.departure !== null || s.status === "left" || s.status === "removed", emote: s.talk,
    })),
  };
};
const seat = (o: Partial<SnapshotSeat> = {}): SnapshotSeat => ({
  id: pid(0), status: "active", isJudge: false, played: false, score: 0, gone: false, emote: null, ...o,
});
type RestPose = "idle" | "writing" | "thinking" | "waiting" | "still";
type Sighting = { key: string; at: number };
type Timing = { loops: Map<string, "idle" | "writing" | "thinking" | "bored" | "impatient" | "still" | "toss">; sightings: Record<string, Sighting>; nextAt: number | null };
const api = avatarState as unknown as {
  GRACE_MS?: number;
  IMPATIENT_MS?: number;
  SLEEP_MS?: number;
  restPoseFor?: (base: string, seat: SnapshotSeat, still?: boolean) => RestPose;
  avatarTiming?: (table: Snapshot, still: boolean, now: number, prev?: Record<string, Sighting>) => Timing;
};
const restPoseFor = (base: string, s: SnapshotSeat, still = false): RestPose => {
  expect(typeof api.restPoseFor).toBe("function");
  return api.restPoseFor!(base, s, still);
};
const avatarTiming = (table: Snapshot, still: boolean, now: number, prev?: Record<string, Sighting>): Timing => {
  expect(typeof api.avatarTiming).toBe("function");
  return api.avatarTiming!(table, still, now, prev);
};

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

// V1, S1 (#181): one resting pose per present seat from public fields only.
describe("avatar pose mapping (#181)", () => {
  test("lobby idle; writing writing; ready waiting; submitting choosing and judge thinking; played waiting; judging non-judge idle; gone/still still", () => {
    expect(restPoseFor("lobby", seat())).toBe("idle");
    expect(restPoseFor("over", seat())).toBe("idle");
    expect(restPoseFor("writing", seat({ status: "writing" }))).toBe("writing");
    expect(restPoseFor("writing", seat({ status: "ready" }))).toBe("waiting");
    expect(restPoseFor("writing", seat({ status: "ready" }), true)).toBe("still");
    expect(restPoseFor("submitting", seat())).toBe("thinking");
    expect(restPoseFor("submitting", seat({ isJudge: true }))).toBe("thinking");
    expect(restPoseFor("submitting", seat({ played: true }))).toBe("waiting");
    expect(restPoseFor("submitting", seat({ status: "writing" }))).toBe("writing");
    expect(restPoseFor("judging", seat({ isJudge: true }))).toBe("thinking");
    expect(restPoseFor("judging", seat({ played: true }))).toBe("idle");
    expect(restPoseFor("submitting", seat({ gone: true }))).toBe("still");
    expect(restPoseFor("submitting", seat(), true)).toBe("still");
  });

  test("fixture tables of 4 (full) and 10 (compact) map every seat to exactly one resting pose", () => {
    const writing4 = tableOf({ n: 4, phase: "WRITING", ready: [3] });
    expect(writing4.seats.map((s) => restPoseFor(writing4.base, s))).toEqual(["writing", "writing", "writing", "waiting"]);
    const submitting4 = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    expect(submitting4.seats.map((s) => restPoseFor(submitting4.base, s))).toEqual(["thinking", "thinking", "waiting", "thinking"]);
    const submitting10 = tableOf({ n: 10, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0, 2, 3, 4, 5, 6, 7, 8, 9] });
    const poses10 = submitting10.seats.map((s) => restPoseFor(submitting10.base, s));
    expect(poses10).toHaveLength(10);
    expect(poses10[1]).toBe("thinking");
    expect(poses10.filter((p) => p === "waiting")).toHaveLength(9);
    expect(restPoseFor(submitting10.base, submitting10.seats[3]!, true)).toBe("still");
  });

  test("restPoseFor is pure over the public snapshot and reads no contract or session", () => {
    const source = readFileSync(new URL("./avatarState.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/@dc\/contracts|game\/GameSession/);
    const table = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    expect(avatarTiming(table, false, 0).loops.get(pid(2))).toBe("idle");
  });
});

// V2, S1 (#181): injected-clock timing: first sighting, grace 3 s, impatient 20 s, sleep 60 s, reset on key change.
describe("avatar waiting timing (#181)", () => {
  test("timing constants are grace 3 s, escalation 20 s and sleep 60 s", () => {
    expect(api.GRACE_MS).toBe(3000);
    expect(api.IMPATIENT_MS).toBe(20000);
    expect(api.SLEEP_MS).toBe(60000);
  });

  test("first sighting starts at that view time; grace 3 s bored, 20 s impatient, 60 s still; the next boundary is absolute", () => {
    const table = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    const first = avatarTiming(table, false, 5000);
    expect(first.loops.get(pid(2))).toBe("idle");
    expect(first.loops.get(pid(0))).toBe("thinking");
    expect(first.loops.get(pid(1))).toBe("thinking");
    expect(first.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 5000 });
    expect(first.nextAt).toBe(8000);
    expect(avatarTiming(table, false, 7999, first.sightings).loops.get(pid(2))).toBe("idle");
    const bored = avatarTiming(table, false, 8000, first.sightings);
    expect(bored.loops.get(pid(2))).toBe("bored");
    expect(bored.nextAt).toBe(25000);
    expect(avatarTiming(table, false, 24999, first.sightings).loops.get(pid(2))).toBe("bored");
    const impatient = avatarTiming(table, false, 25000, first.sightings);
    expect(impatient.loops.get(pid(2))).toBe("impatient");
    expect(impatient.nextAt).toBe(65000);
    expect(avatarTiming(table, false, 64999, first.sightings).loops.get(pid(2))).toBe("impatient");
    const asleep = avatarTiming(table, false, 65000, first.sightings);
    expect(asleep.loops.get(pid(2))).toBe("still");
    expect(asleep.nextAt).toBeNull();
  });

  test("an equal view keeps the sighting, a pose-key change resets it, and a late opener starts its own local sighting", () => {
    const table = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    const first = avatarTiming(table, false, 0);
    const equal = avatarTiming(tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] }), false, 6000, first.sightings);
    expect(equal.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 0 });
    expect(equal.nextAt).toBe(20000);
    expect(equal.loops.get(pid(2))).toBe("bored");
    // A changed pose key (played -> writing) resets the sighting at the new view time.
    const changed = avatarTiming({ ...table, seats: table.seats.map((s) => (s.id === pid(2) ? { ...s, played: false, status: "writing" } : s)) }, false, 9000, first.sightings);
    expect(changed.sightings[pid(2)]).toEqual({ key: "submitting:writing:writing", at: 9000 });
    expect(changed.nextAt).toBeNull();
    expect(changed.loops.get(pid(2))).toBe("writing");
    // Back to waiting: the sighting starts at that view time, not the old one.
    const back = avatarTiming(table, false, 12000, changed.sightings);
    expect(back.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 12000 });
    expect(back.loops.get(pid(2))).toBe("idle");
    expect(back.nextAt).toBe(15000);
    // A late opener at 100 s starts at 100 s: no server truth, no instant impatience.
    const late = avatarTiming(table, false, 100000);
    expect(late.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 100000 });
    expect(late.loops.get(pid(2))).toBe("idle");
    expect(late.nextAt).toBe(103000);
  });

  test("a coalesced writing-ready to submitting-played change resets the sighting and grants a fresh grace", () => {
    const writing = tableOf({ n: 4, phase: "WRITING", ready: [2] });
    const ready = avatarTiming(writing, false, 0);
    expect(ready.sightings[pid(2)]).toEqual({ key: "writing:ready:waiting", at: 0 });
    expect(avatarTiming(writing, false, 25000, ready.sightings).loops.get(pid(2))).toBe("impatient");
    // The seat moves directly from writing-ready to submitting-played in one view: the key must change even though both are waiting.
    const submitting = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    const coalesced = avatarTiming(submitting, false, 40000, ready.sightings);
    expect(coalesced.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 40000 });
    expect(coalesced.loops.get(pid(2))).toBe("idle");
    expect(coalesced.nextAt).toBe(43000);
  });

  test("reduced motion and pause force still frames with no next boundary, and non-waiting poses schedule nothing", () => {
    const table = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    const still = avatarTiming(table, true, 8000);
    for (const loop of still.loops.values()) expect(loop).toBe("still");
    expect(still.nextAt).toBeNull();
    expect(still.sightings[pid(2)]).toEqual({ key: "submitting:active:still", at: 8000 });
    const lobby = avatarTiming(tableOf({ n: 4, phase: "LOBBY" }), false, 0);
    expect(lobby.nextAt).toBeNull();
    expect([...lobby.loops.values()].every((l) => l === "idle")).toBe(true);
  });

  test("talk replaces a waiting loop with idle while keeping its sighting, then the prior timed pose resumes on clear", () => {
    const base = (talk: string | null) => tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 2: talk } });
    const first = avatarTiming(base(null), false, 0);
    const talking = avatarTiming(base("Nice"), false, 10000, first.sightings);
    expect(talking.loops.get(pid(2))).toBe("idle");
    expect(talking.sightings[pid(2)]).toEqual({ key: "submitting:active:waiting", at: 0 });
    expect(talking.nextAt).toBeNull();
    const cleared = avatarTiming(base(null), false, 25000, talking.sightings);
    expect(cleared.loops.get(pid(2))).toBe("impatient");
    expect(cleared.nextAt).toBe(60000);
    // Writing/thinking loops keep running while talk only overrides the expression.
    const writing = avatarTiming(tableOf({ n: 4, phase: "WRITING", talk: { 0: "Hi" } }), false, 0);
    expect(writing.loops.get(pid(0))).toBe("writing");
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
    expect(states.get(pid(1))).toEqual({ expression: "surprised", oneShot: "emote", loop: "thinking", pose: "thinking" });
    const cleared = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], talk: { 1: null } });
    const after = avatarState.avatarStatesFor(talk, cleared, false);
    expect(after.get(pid(1))!.expression).toBe("thinking");
    expect(after.get(pid(1))!.oneShot).toBeNull();
    expect(after.get(pid(1))!.loop).toBe("thinking");
  });

  test("a score rise sets the happy expression and the score shot, with the choosing loop, and no winnerId is read", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const risen = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], scores: { 2: 9 } });
    const states = avatarState.avatarStatesFor(before, risen, false);
    expect(states.get(pid(2))).toEqual({ expression: "happy", oneShot: "score", loop: "thinking", pose: "thinking" });
  });

  test("a departure transition renders the departed seat as a still frame with no one-shot", () => {
    const playing = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const left = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], departed: [3] });
    expect(shots(playing, left)[pid(3)]).toBe("leave");
    const states = avatarState.avatarStatesFor(playing, left, false);
    expect(states.get(pid(3))).toEqual({ expression: "sad", oneShot: null, loop: "still", pose: "still" });
  });

  test("reduced motion forces still frames and omits every one-shot, keeping each seat's semantic pose accent", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [] });
    const next = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 1: "Nice" } });
    const states = avatarState.avatarStatesFor(before, next, true);
    for (const state of states.values()) {
      expect(state.loop).toBe("still");
      expect(state.oneShot).toBeNull();
    }
    expect(states.get(pid(1))!.expression).toBe("surprised");
    expect(states.get(pid(1))!.pose).toBe("thinking");
    expect(states.get(pid(2))!.pose).toBe("waiting");
    expect(states.get(pid(0))!.pose).toBe("thinking");
  });

  test("avatarStatesFor takes optional timed loops and keeps emote overriding only a waiting loop", () => {
    const before = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2] });
    const first = avatarTiming(before, false, 0);
    const timed = avatarTiming(before, false, 20000, first.sightings);
    const states = avatarState.avatarStatesFor(before, before, false, timed.loops);
    expect(states.get(pid(2))!.loop).toBe("impatient");
    expect(states.get(pid(2))!.pose).toBe("waiting");
    const talked = tableOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [2], talk: { 2: "Hi" } });
    const talking = avatarState.avatarStatesFor(before, talked, false, avatarTiming(talked, false, 20000, timed.sightings).loops);
    expect(talking.get(pid(2))!.loop).toBe("idle");
    expect(talking.get(pid(2))!.pose).toBe("idle");
    expect(talking.get(pid(2))!.expression).toBe("surprised");
  });

  test("the fixture helper keeps the id set stable for the tests", () => {
    expect(tableOf({ n: 3, phase: "LOBBY" }).seats.map((s) => s.id)).toEqual([pid(0), pid(1), pid(2)]);
    expect(tableView({ n: 3, phase: "LOBBY" }).view).not.toBeNull();
  });
});
