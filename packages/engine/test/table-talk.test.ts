// #167: setTableTalk through the real REGISTRY (LLD 1 7.1, 7.2, 8.3, 8.5): the guard ladder, one per round/epoch,
// the clear boundaries, and no talk in history, a RoundRecord or a RoundDoc (LLD 1 section 8.3; LLD 2 sections 5.1 and 5.3).
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { decide } from "../src/decide";
import { toRoundDoc } from "../src/project";
import { makeRng } from "../src/rng";
import type { Accepted, Actor, Ctx, Game, Rejection } from "../src/types";
import { checkAll } from "./support/checks";
import { GAME_ID, HOST_UID, cid, ctxFor, makeGame, makePlayer, pid, userActor } from "./support/factories";
import { cmd, seat } from "./support/run";
import { assertProperty } from "./support/fc";
import { park, roundGame } from "./support/round-fixtures";

const TALK_EMOTES = ["Ha!", "Nice", "Ouch", "Hmm…", "Hurry up", "Good luck", "Wow", "GG"] as const; // pinned to the contracts const by contracts-view-enums.test.ts
const as = (n: number, over: Partial<Ctx> = {}): Ctx => ctxFor({ actor: seat(n), ...over });
const accepted = (g: Game | null, c: object, ctx: Ctx = ctxFor()): Accepted => {
  const r = decide(g, cmd(c), ctx);
  if (!r.ok) throw new Error(`expected an acceptance of ${JSON.stringify(c)}, got ${JSON.stringify(r.error)}`);
  checkAll({ index: 0, before: g, cmd: c, result: r, actor: ctx.actor, drafts: ctx.drafts });
  return r.value;
};
const rejected = (g: Game | null, c: object, ctx: Ctx = ctxFor()): Rejection => {
  const r = decide(g, cmd(c), ctx);
  if (r.ok) throw new Error(`expected a rejection of ${JSON.stringify(c)}, got an acceptance`);
  return r.error;
};
const talk = (emote: unknown = "Nice", extra: object = {}) => ({ type: "setTableTalk", emote, ...extra });
const hasTalk = (g: Game): boolean => g.players.some((p) => Object.hasOwn(p, "talk"));
const talkOf = (g: Game, n: number): unknown => g.players.find((p) => p.id === pid(n))?.talk;
const writing = (over: Partial<Game> = {}): Game => makeGame({
  phase: "WRITING", version: 12, target: 3, writeCounts: { red: 10, green: 0 },
  players: [0, 1, 2].map((i) => makePlayer(i, { status: i === 1 ? "ready" : "writing", writeTarget: { red: 10, green: 0 } })),
  ...over,
});
const submitting = (): Game => roundGame({ n: 4, judge: 1, submitted: [2] });
const judging = (): Game => roundGame({ n: 4, judge: 1, submitted: [2, 3], phase: "JUDGING" });

describe("#167 setTableTalk effect (7.2)", () => {
  test("sets the actor's talk, emits no event, bumps version and leaves the round and changedAtVersion untouched", () => {
    const g = submitting();
    const beforeRound = structuredClone(g.round);
    const v = accepted(g, talk("Nice"), as(0));
    expect(talkOf(v.state, 0)).toBe("Nice");
    expect(v.state.players.find((p) => p.id === pid(0))).toMatchObject({ talk: "Nice" });
    expect(v.events).toEqual([]);
    expect(v.aggregateChanged).toBe(true);
    expect(v.aggregateChanged && v.state.version).toBe(g.version + 1);
    expect(v.redactEnvelope).toBe(false);
    expect(v.roundRecords).toEqual([]);
    expect(v.state.round).toEqual(beforeRound);
    expect(v.state.history).toEqual(g.history);
    checkAll({ index: 0, before: g, cmd: talk("Nice"), result: { ok: true, value: v }, actor: as(0).actor, drafts: {} });
  });

  test("every catalog id is accepted", () => {
    for (const id of TALK_EMOTES) {
      expect(talkOf(accepted(submitting(), talk(id), as(0)).state, 0)).toBe(id);
    }
  });

  test("one per round/epoch: a second call is ALREADY_TALKED with no detail and changes nothing", () => {
    const once = accepted(submitting(), talk("Nice"), as(2)).state;
    const before = structuredClone(once);
    expect(rejected(once, talk("GG"), as(2))).toStrictEqual({ code: "ALREADY_TALKED" });
    expect(rejected(once, talk("Nice"), as(2))).toStrictEqual({ code: "ALREADY_TALKED" });
    expect(once).toEqual(before);
    // In WRITING the epoch runs until openRound: a second emote is also refused.
    const w = accepted(writing(), talk("Wow"), as(0)).state;
    expect(rejected(w, talk("Ha!"), as(0))).toStrictEqual({ code: "ALREADY_TALKED" });
  });

  test("property: any seated non-departed actor is accepted once; a second call is ALREADY_TALKED and other seats are unaffected", () => {
    const arb = fc.record({ n: fc.integer({ min: 3, max: 6 }), judge: fc.nat(5), who: fc.nat(5), emote: fc.constantFrom(...TALK_EMOTES), other: fc.constantFrom(...TALK_EMOTES) });
    assertProperty(fc.property(arb, fc.integer(), ({ n, judge, who, emote, other }, seed) => {
      const w = who % n;
      const g = roundGame({ n, judge: judge % n });
      const first = accepted(g, talk(emote), as(w, { rng: makeRng(`${seed}:a`) }));
      expect(talkOf(first.state, w)).toBe(emote);
      expect(rejected(first.state, talk(other), as(w, { rng: makeRng(`${seed}:b`) }))).toStrictEqual({ code: "ALREADY_TALKED" });
      for (let k = 0; k < n; k++) if (k !== w) expect(talkOf(first.state, k)).toBeUndefined();
    }));
  });
});

describe("#167 setTableTalk guard ladder (5.3, 7.1)", () => {
  test("actor: stranger, system, unseated host and a departed seat are NOT_AUTHORIZED", () => {
    const g = submitting();
    expect(rejected(g, talk("Nice"), ctxFor({ actor: userActor("stranger") }))).toStrictEqual({ code: "NOT_AUTHORIZED" });
    expect(rejected(g, talk("Nice"), ctxFor({ actor: { kind: "system" } }))).toStrictEqual({ code: "NOT_AUTHORIZED" });
    const unseated = { ...g, players: g.players.filter((p) => p.id !== pid(0)) };
    expect(rejected(unseated, talk("Nice"), as(0))).toStrictEqual({ code: "NOT_AUTHORIZED" });
    const left = { ...g, players: g.players.map((p) => (p.id === pid(2) ? { ...p, status: "left" as const } : p)) };
    expect(rejected(left, talk("Nice"), as(2))).toStrictEqual({ code: "NOT_AUTHORIZED" });
    const removed = { ...g, players: g.players.map((p) => (p.id === pid(2) ? { ...p, status: "removed" as const } : p)) };
    expect(rejected(removed, talk("Nice"), as(2))).toStrictEqual({ code: "NOT_AUTHORIZED" });
  });

  test("phases: WRITING and PLAYING are allowed; LOBBY, FINISHED and ENDED are WRONG_PHASE; null state is NOT_FOUND", () => {
    expect(rejected(null, talk("Nice"))).toStrictEqual({ code: "NOT_FOUND" });
    for (const phase of ["LOBBY", "FINISHED", "ENDED"] as const) {
      const g = makeGame({ phase, players: [makePlayer(0, { status: phase === "LOBBY" ? "writing" : "active" }), makePlayer(1, { status: "active" }), makePlayer(2, { status: "active" })] });
      expect([phase, rejected(g, talk("Nice"), as(0))]).toEqual([phase, { code: "WRONG_PHASE" }]);
    }
    expect(accepted(writing(), talk("Nice"), as(0)).state.phase).toBe("WRITING");
  });

  test("paused: PAUSED in both PLAYING and WRITING; an unpaused game accepts", () => {
    expect(rejected({ ...submitting(), paused: true }, talk("Nice"), as(0))).toStrictEqual({ code: "PAUSED" });
    expect(rejected({ ...judging(), paused: true }, talk("Nice"), as(0))).toStrictEqual({ code: "PAUSED" });
    expect(rejected({ ...writing(), paused: true }, talk("Nice"), as(0))).toStrictEqual({ code: "PAUSED" });
    expect(talkOf(accepted({ ...submitting(), paused: false }, talk("Nice"), as(0)).state, 0)).toBe("Nice");
  });

  test("seated players are accepted in every seat: judge, submitted, unsubmitted and a sit-out (active but off the roster); a late joiner writing is accepted", () => {
    const g = judging();
    for (const n of [0, 1, 2, 3]) {
      const r = accepted(g, talk("Nice"), as(n));
      expect(talkOf(r.state, n)).toBe("Nice");
      expect(r.events).toEqual([]);
    }
    const sitOut: Game = { ...submitting(), round: { ...(submitting().round as NonNullable<Game["round"]>), roster: [pid(0), pid(1), pid(2)] } };
    expect(talkOf(accepted(sitOut, talk("Nice"), as(3)).state, 3)).toBe("Nice");
    const late: Game = { ...submitting(), players: [...submitting().players, makePlayer(5, { status: "writing", joinOrder: 5, writeTarget: { red: 10, green: 8 }, writeProgress: { red: 0, green: 0 } })] };
    expect(talkOf(accepted(late, talk("Nice"), as(5)).state, 5)).toBe("Nice");
    const w = writing();
    expect(talkOf(accepted(w, talk("Nice"), as(1)).state, 1)).toBe("Nice"); // ready
    expect(talkOf(accepted(w, talk("Nice"), as(2)).state, 2)).toBe("Nice"); // writing
  });

  test("payload: an unknown id, a wrong type, a missing emote and an extra key are INVALID_ARGUMENT; expectedVersion is ignored", () => {
    const g = submitting();
    for (const bad of [talk("Dance"), talk(""), talk("nice"), talk(5), talk(null), talk(["Nice"]), talk({}), { type: "setTableTalk" }, { type: "setTableTalk", emote: "Nice", extra: 1 }, { type: "setTableTalk", emote: "Nice", text: "hi" }]) {
      expect([JSON.stringify(bad), rejected(g, bad, as(0))]).toEqual([JSON.stringify(bad), { code: "INVALID_ARGUMENT" }]);
    }
    for (const v of [0, 1, 999, -1, "5", null, Number.NaN]) {
      expect(accepted(g, talk("Nice", { expectedVersion: v }), as(0)).state.round?.changedAtVersion).toBe(g.round?.changedAtVersion);
    }
  });

  test("guard order: actor before phase; phase before payload; paused before payload; payload before ALREADY_TALKED", () => {
    const g = submitting();
    expect(rejected(g, talk("Dance"), ctxFor({ actor: userActor("stranger") }))).toStrictEqual({ code: "NOT_AUTHORIZED" });
    expect(rejected(makeGame({ phase: "LOBBY", players: [makePlayer(0)] }), talk("Dance"), as(0))).toStrictEqual({ code: "WRONG_PHASE" });
    expect(rejected({ ...g, paused: true }, talk("Dance"), as(0))).toStrictEqual({ code: "PAUSED" });
    const once = accepted(g, talk("Nice"), as(0)).state;
    expect(rejected(once, talk("Dance"), as(0))).toStrictEqual({ code: "INVALID_ARGUMENT" });
    expect(rejected(once, talk("GG"), as(0))).toStrictEqual({ code: "ALREADY_TALKED" });
  });
});

describe("#167 clear boundaries and no history (8.3, 8.5)", () => {
  test("openRound clears talk: pickWinner resolving into the next round clears the same commit", () => {
    const g = accepted(judging(), talk("Nice"), as(0)).state;
    const g2 = accepted(g, talk("GG"), as(1)).state;
    expect(talkOf(g2, 0)).toBe("Nice");
    expect(talkOf(g2, 1)).toBe("GG");
    const win = (g2.round?.revealOrder ?? [])[0] as string;
    const v = accepted(g2, { type: "pickWinner", submissionId: win, expectedVersion: g2.round?.changedAtVersion }, as(1));
    expect(v.state.round?.number).toBe(2);
    expect(hasTalk(v.state)).toBe(false);
    // The next round is a new epoch for everyone.
    expect(talkOf(accepted(v.state, talk("Ha!"), as(0)).state, 0)).toBe("Ha!");
  });

  test("a round void and reopen clears talk (the leaving submitter empties the reveal)", () => {
    const one: Game = { ...roundGame({ n: 4, judge: 1, submitted: [2], phase: "JUDGING" }), players: roundGame({ n: 4, judge: 1, submitted: [2], phase: "JUDGING" }).players.map((p) => (p.id === pid(0) ? { ...p, talk: "Nice" as const } : p)) };
    const v = accepted(one, { type: "leave" }, as(2));
    expect(v.events.some((e) => e.t === "RoundVoided")).toBe(true);
    expect(v.state.round?.number).toBe(1);
    expect(hasTalk(v.state)).toBe(false);
  });

  test("openRound from WRITING (beginPlay via the last finishWriting) clears talk", () => {
    // A valid WRITING game from startGame seeds a pack and targets, then saveDraft/finishWriting for each seat; talk before the last finish.
    const mint = (() => { let n = 100; return () => cid(n++); })();
    const created = accepted(null, { type: "createGame", gameId: GAME_ID, roomCode: "BCDF", hostId: HOST_UID, hostPlayerId: pid(0), hostName: "Host" }, ctxFor({ actor: userActor(HOST_UID), mintId: mint })).state;
    let g = accepted(created, { type: "join", playerId: pid(1), name: "Ann" }, as(1)).state;
    g = accepted(g, { type: "join", playerId: pid(2), name: "Bo" }, as(2)).state;
    g = accepted(g, { type: "startGame" }, as(0, { mintId: mint })).state;
    expect(g.phase).toBe("WRITING");
    let drafts: Record<string, { red: string[]; green: string[] }> = {};
    for (const i of [0, 1, 2]) {
      const p = g.players.find((x) => x.id === pid(i)) as Game["players"][number];
      const t = p.writeTarget as { red: number; green: number };
      const draft = { red: Array.from({ length: t.red }, (_, k) => `r ${i} ${k}`), green: Array.from({ length: t.green }, (_, k) => `g ${i} ${k}`) };
      drafts = { ...drafts, [pid(i)]: draft };
      const v = accepted(g, { type: "saveDraft", ...draft }, as(i, { drafts }));
      g = v.state;
    }
    if (g.phase === "WRITING") {
      g = accepted(g, talk("Nice"), as(0, { drafts })).state;
      expect(talkOf(g, 0)).toBe("Nice");
    }
    let played = false;
    for (const i of [0, 1, 2]) {
      if (played) break;
      const v = accepted(g, { type: "finishWriting" }, as(i, { drafts, mintId: mint }));
      g = v.state;
      if (g.phase === "PLAYING") played = true;
    }
    expect(played).toBe(true);
    expect(g.round?.number).toBe(1);
    expect(hasTalk(g)).toBe(false);
  });

  test("FINISHED clears talk and carries none in history, a RoundRecord, a RoundDoc or events", () => {
    const g = roundGame({ n: 4, judge: 1, target: 1, submitted: [2, 3], phase: "JUDGING" });
    const talked = accepted(g, talk("Nice"), as(0)).state;
    const win = (talked.round?.revealOrder ?? [])[0] as string;
    const v = accepted(talked, { type: "pickWinner", submissionId: win, expectedVersion: talked.round?.changedAtVersion }, as(1));
    expect(v.state.phase).toBe("FINISHED");
    expect(hasTalk(v.state)).toBe(false);
    expect(JSON.stringify(v.state.history)).not.toMatch(/"talk"/);
    expect(JSON.stringify(v.roundRecords)).not.toMatch(/"talk"|"emote"/);
    expect(JSON.stringify(v.events)).not.toMatch(/"talk"|"emote"/);
    const doc = toRoundDoc(v.roundRecords[0]!);
    expect(JSON.stringify(doc)).not.toMatch(/"talk"|"emote"/);
    expect(Object.keys(doc)).not.toContain("talk");
  });

  test("ENDED clears talk on endGame", () => {
    const g = accepted(submitting(), talk("Nice"), as(0)).state;
    const v = accepted(g, { type: "endGame" }, as(0));
    expect(v.state.phase).toBe("ENDED");
    expect(hasTalk(v.state)).toBe(false);
  });

  test("leave and removePlayer clear the departing seat's talk and leave the others'", () => {
    let g = accepted(submitting(), talk("Nice"), as(0)).state;
    g = accepted(g, talk("GG"), as(2)).state;
    const left = accepted(g, { type: "leave" }, as(2));
    expect(hasTalk(left.state)).toBe(true);
    expect(talkOf(left.state, 2)).toBeUndefined();
    expect(talkOf(left.state, 0)).toBe("Nice");
    expect(Object.hasOwn(left.state.players.find((p) => p.id === pid(2)) as object, "talk")).toBe(false);
    const removed = accepted(g, { type: "removePlayer", playerId: pid(2) }, as(0));
    expect(talkOf(removed.state, 2)).toBeUndefined();
    expect(talkOf(removed.state, 0)).toBe("Nice");
  });

  test("EventDoc inputs: setTableTalk returns events [], keeps the seed and redactEnvelope false (the Store writes events: [] with the envelope), and changes only the actor's talk", () => {
    const g = submitting();
    const ctx = as(0, { rng: makeRng("talk-event-seed") });
    const v = accepted(g, talk("Nice"), ctx);
    expect(v.events).toEqual([]);
    expect(v.aggregateChanged).toBe(true);
    expect(v.redactEnvelope).toBe(false); // unlike finishWriting, the EventDoc keeps seed and actorPlayerId
    expect(v.seed).toBe("talk-event-seed");
    expect(v.draftChanges).toEqual([]);
    expect(v.roundRecords).toEqual([]);
    expect(v.state.version).toBe(g.version + 1);
    expect(v.state.cards).toEqual(g.cards);
    expect(v.state.pools).toEqual(g.pools);
    expect(v.state.round).toEqual(g.round);
    expect(v.state.history).toEqual(g.history);
    expect(v.state.players.map((p) => p.id)).toEqual(g.players.map((p) => p.id));
    expect(v.state.players.map((p) => p.talk)).toEqual(["Nice", undefined, undefined, undefined, undefined]);
    // the EventDoc body cannot carry hidden card, pitch, hand or draft data because the handler emits no event
    expect(JSON.stringify(v.events)).not.toMatch(/PITCH-P2|c_|DRAFT|hand|draft/);
  });
});

describe("#167 departed helpers", () => {
  test("park leaves a departed seat without talk", () => {
    const g = park(submitting(), 2, "left");
    expect(talkOf(g, 2)).toBeUndefined();
  });
});
