// 5.11 (#135): the built-in pack at startGame, the red reserve, red-only writing, the no-repeat envelope,
// determinism, the absence of any origin marker and the aggregate size. LLD 1 sections 8.4, 9.3, 9.4, 15.2 (E5, E7, E8).
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { Command } from "@dc/contracts";
import type { PackId } from "../src/content";
import { getPack } from "../src/content";
import { decide } from "../src/decide";
import { makeProjector, viewersOf } from "../src/project";
import { makeRng } from "../src/rng";
import type { Accepted, Ctx, Draft, DomainEvent, Game, GameDrafts, RoundRecord, Settings } from "../src/types";
import { checkAll, checkConservation, zoneIds } from "./support/checks";
import { GAME_ID, HOST_UID, DEFAULT_SETTINGS, addCard, cid, counterMintId, ctxFor, makeGame, makePlayer, pid, recordingRng } from "./support/factories";
import { assertProperty } from "./support/fc";
import { enumerators } from "./support/legal";
import { cmd, host, seat } from "./support/run";
import { progressDriver, runScenario } from "./support/scenario";

const env = (): Record<string, string | undefined> => ({ ...process.env, FC_NUM_RUNS: process.env.FC_NUM_RUNS ?? "3" });

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>(): void => undefined;
// E1: the pack is a settings key, not a top-level aggregate field (5.12, #136).
assertType<Equal<Game["settings"]["pack"], PackId>>();
assertType<Equal<Game["settings"]["pack"], Settings["pack"]>>();
assertType<Equal<"pack" extends keyof Game ? true : false, false>>();

const accepted = (state: Game | null, c: object, ctx: Ctx): Accepted => {
  const r = decide(state, cmd(c), ctx);
  if (!r.ok) throw new Error(`expected an acceptance of ${JSON.stringify(c)}, got ${JSON.stringify(r.error)}`);
  return r.value;
};

const lobby = (pack: PackId, n: number): Game => makeGame({ settings: { ...DEFAULT_SETTINGS, pack }, version: 3, players: Array.from({ length: n }, (_, i) => makePlayer(i)) });

const startState = (pack: PackId, n: number, ctx: Ctx = ctxFor({ mintId: counterMintId(1000) })): Game => accepted(lobby(pack, n), { type: "startGame" }, ctx).state;

const textOf = (g: Game, id: string): string => g.cards[id]?.text ?? `?${id}`;
const writtenTexts = (seed: number, i: number): string[] => Array.from({ length: 10 }, (_, k) => `written ${seed} p${i} r${k}`);

interface Written { state: Game; mint: () => string; written: string[]; added: number[] }

/** startGame then every player writes 10 red (0 green) and finishes, with one shared counter mint. The last finish begins play. */
function writeThrough(pack: PackId, n: number, seed: number, mintFrom = 2000): Written {
  const mint = counterMintId(mintFrom);
  let state = accepted(lobby(pack, n), { type: "startGame" }, ctxFor({ mintId: mint, rng: makeRng(`${seed}:start`) })).state;
  const drafts: Record<string, Draft> = {};
  const written: string[] = [];
  const added: number[] = [];
  for (let i = 0; i < n; i++) {
    const red = writtenTexts(seed, i);
    written.push(...red);
    drafts[pid(i)] = { red, green: [] };
    const before = Object.keys(state.cards).length;
    state = accepted(state, { type: "finishWriting" }, ctxFor({ rng: makeRng(`${seed}:finish:${i}`), mintId: mint, actor: seat(i), drafts: drafts as GameDrafts })).state;
    added.push(Object.keys(state.cards).length - before);
  }
  return { state, mint, written, added };
}

interface RecordRun {
  state: Game;
  dealt: string[];
  hands: string[];
  rounds: { number: number; plays: string[] }[];
  written: string[];
  events: DomainEvent[];
  records: RoundRecord[];
  added: number[];
}

/**
 * Plays a pack game to its end. Every non-judge active player confirms their first hand card each round; the judge picks the
 * lowest-scored submitter (ties by joinOrder), so the scores stay even and the game reaches the record length. `maxRounds` stops early.
 */
function playRecord(pack: PackId, n: number, seed: number, opts: { check?: boolean; maxRounds?: number } = {}): RecordRun {
  const { state: dealtState, mint, written, added: finishAdded } = writeThrough(pack, n, seed);
  let state = dealtState;
  const dealt = state.players.flatMap((p) => p.hand.map((id) => textOf(state, id)));
  const rounds: { number: number; plays: string[] }[] = [];
  const events: DomainEvent[] = [];
  const records: RoundRecord[] = [];
  const added: number[] = [...finishAdded];
  const limit = opts.maxRounds ?? Number.POSITIVE_INFINITY;
  let index = 0;
  while (state.phase === "PLAYING" && rounds.length < limit && index < 60) {
    const open = state.round;
    if (open === null || open.judgeId === null) throw new Error("a PLAYING pack game has no round or judge");
    for (const player of [...state.players].sort((a, b) => a.joinOrder - b.joinOrder)) {
      const round = state.round;
      if (round === null || round.phase !== "SUBMITTING" || player.id === round.judgeId || player.status !== "active" || round.submissions.some((s) => s.playerId === player.id)) continue;
      const before = state;
      const v = accepted(state, { type: "confirmSubmission", cardId: player.hand[0], expectedVersion: round.changedAtVersion }, ctxFor({ rng: makeRng(`${seed}:confirm:${round.number}:${player.joinOrder}`), mintId: mint, actor: seat(player.joinOrder) }));
      if (opts.check === true) checkAll({ index: index++, seed, before, cmd: { type: "confirmSubmission" }, result: { ok: true, value: v }, actor: seat(player.joinOrder), drafts: {} });
      added.push(Object.keys(v.state.cards).length - Object.keys(before.cards).length);
      events.push(...v.events);
      state = v.state;
    }
    const closed = state.round;
    if (closed === null || closed.phase !== "JUDGING") throw new Error(`round ${open.number} did not close (${closed?.phase ?? "no round"})`);
    const score = (id: string): number => state.players.find((p) => p.id === id)?.scorePile.length ?? Number.MAX_SAFE_INTEGER;
    const joinOrder = (id: string): number => state.players.find((p) => p.id === id)?.joinOrder ?? Number.MAX_SAFE_INTEGER;
    const winner = closed.submissions.reduce((best, s) => (score(s.playerId) < score(best.playerId) || (score(s.playerId) === score(best.playerId) && joinOrder(s.playerId) < joinOrder(best.playerId)) ? s : best));
    const before = state;
    const picked = accepted(state, { type: "pickWinner", submissionId: winner.cardId, expectedVersion: closed.changedAtVersion }, ctxFor({ rng: makeRng(`${seed}:pick:${closed.number}`), mintId: mint, actor: seat(joinOrder(closed.judgeId as string)) }));
    if (opts.check === true) checkAll({ index: index++, seed, before, cmd: { type: "pickWinner" }, result: { ok: true, value: picked }, actor: seat(joinOrder(closed.judgeId as string)), drafts: {} });
    added.push(Object.keys(picked.state.cards).length - Object.keys(before.cards).length);
    events.push(...picked.events);
    records.push(...picked.roundRecords);
    rounds.push({ number: closed.number, plays: picked.roundRecords.flatMap((r) => r.playsDetail.map((d) => d.text)) });
    state = picked.state;
  }
  const hands = state.players.flatMap((p) => p.hand.map((id) => textOf(state, id)));
  return { state, dealt, hands, rounds, written, events, records, added };
}

/** The plays that repeat an earlier played text (the first use of a text is never a repeat). */
function repeats(rounds: readonly { number: number; plays: string[] }[]): { round: number; text: string }[] {
  const seen = new Set<string>();
  const out: { round: number; text: string }[] = [];
  for (const r of rounds) for (const text of r.plays) { if (seen.has(text)) out.push({ round: r.number, text }); seen.add(text); }
  return out;
}

/** Every distinct red text the supply gave up: the plays plus the cards still held when the game ended (the deal is not counted twice). */
const uniqueCount = (run: RecordRun): number => new Set([...run.rounds.flatMap((r) => r.plays), ...run.hands]).size;

// ---------------------------------------------------------------------------------------------------------------------
// V2: startGame materialises the chosen pack in one command.

describe("startGame materialises the chosen pack (8.4, 9.3, E5, E7)", () => {
  test("a factory game defaults to the family pack in settings, with no top-level pack", () => {
    const g = makeGame();
    expect(g.settings.pack).toBe("family");
    expect(Object.hasOwn(g, "pack")).toBe(false);
  });

  test.each([
    ["family" as const, 3, 150, 120],
    ["family" as const, 10, 150, 120],
    ["adult" as const, 3, 210, 160],
    ["adult" as const, 10, 210, 160],
  ])("%s at n=%i: %i red reserve + %i green deck, every id minted, keys sorted, writeCounts {10,0}", (pack, n, red, green) => {
    const mint = counterMintId(5000);
    const v = accepted(lobby(pack, n), { type: "startGame" }, ctxFor({ mintId: mint }));
    const s = v.state;
    expect(s.pools.redReserve ?? []).toHaveLength(red);
    expect(s.pools.greenDeck ?? []).toHaveLength(green);
    expect(Object.keys(s.cards)).toHaveLength(red + green);
    expect(s.pools.redDeck).toHaveLength(0);
    expect([...(s.pools.redReserve ?? [])].map((id) => s.cards[id]?.text)).toEqual([...getPack(pack).red]);
    expect(s.pools.greenDeck.map((id) => s.cards[id]?.text)).toEqual([...getPack(pack).green]);
    expect(s.writeCounts).toEqual({ red: 10, green: 0 });
    const keys = Object.keys(s.cards);
    expect(keys).toEqual([...keys].sort());
    expect(keys.sort()).toEqual(Array.from({ length: red + green }, (_, k) => cid(5000 + k)).sort());
  });

  test("E6 a LOBBY pack change before start is honoured at startGame", () => {
    const changed = accepted(lobby("family", 3), { type: "updateSettings", patch: { pack: "adult" } }, ctxFor({ actor: host })).state;
    expect(changed.settings.pack).toBe("adult");
    const started = accepted(changed, { type: "startGame" }, ctxFor({ mintId: counterMintId(5000) })).state;
    expect(started.pools.redReserve ?? []).toHaveLength(210);
    expect([...(started.pools.redReserve ?? [])].slice(0, 3).map((id) => started.cards[id]?.text)).toEqual([...getPack("adult").red].slice(0, 3));
    expect(started.pools.greenDeck).toHaveLength(160);
  });

  test("the opening deal is entirely player-written; the reserve and the pack green are untouched by it", () => {
    const run = writeThrough("family", 3, 4);
    expect(run.state.phase).toBe("PLAYING");
    const hands = run.state.players.flatMap((p) => p.hand.map((id) => textOf(run.state, id)));
    expect(hands).toHaveLength(21);
    const written = new Set(run.written);
    for (const text of hands) expect(written.has(text)).toBe(true);
    expect((run.state.pools.redReserve ?? []).length).toBeGreaterThan(0);
  });

  test("E7 after start, a pack patch is WRONG_PHASE and changes nothing; an accepted profanity patch leaves the pools and registry deep-equal", () => {
    const started = startState("family", 4);
    const before = structuredClone({ reserve: started.pools.redReserve, green: started.pools.greenDeck, cards: started.cards, writeCounts: started.writeCounts });
    const refused = decide(started, cmd({ type: "updateSettings", patch: { pack: "adult" } }), ctxFor({ actor: host }));
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("a post-start pack patch was accepted");
    expect(refused.error).toEqual({ code: "WRONG_PHASE" });
    expect({ reserve: started.pools.redReserve, green: started.pools.greenDeck, cards: started.cards, writeCounts: started.writeCounts }).toEqual(before);
    const after = accepted(started, { type: "updateSettings", patch: { profanity: "off" } }, ctxFor({ actor: host })).state;
    expect({ reserve: after.pools.redReserve, green: after.pools.greenDeck, cards: after.cards, writeCounts: after.writeCounts }).toEqual(before);
    expect(after.settings.pack).toBe("family");
  });

  test("E8 an aggregate with no pack (pre-5.12 shape) starts as family", () => {
    const legacy = makeGame({ version: 3, players: [0, 1, 2].map((i) => makePlayer(i)) });
    const withoutPack = { ...legacy, settings: { ...legacy.settings, pack: undefined } } as unknown as Game;
    expect(Object.hasOwn(withoutPack.settings, "pack")).toBe(true); // the property is absent as a value, not from the type
    const started = accepted(withoutPack, { type: "startGame" }, ctxFor({ mintId: counterMintId(5000) })).state;
    expect(started.pools.redReserve ?? []).toHaveLength(150);
    expect(started.pools.greenDeck).toHaveLength(120);
    expect([...(started.pools.redReserve ?? [])].map((id) => started.cards[id]?.text)).toEqual([...getPack("family").red]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V1/V4: the reserve is a real zone, and only startGame adds pack cards.

describe("the red reserve is a zone (8.4, E5)", () => {
  test("zoneIds counts the red reserve", () => {
    const base = makeGame();
    const g: Game = { ...base, cards: { [cid(1)]: { kind: "red", text: "reserve" } }, pools: { ...base.pools, redReserve: [cid(1)] } };
    expect(zoneIds(g)).toContain(cid(1));
  });

  test("checkConservation allows startGame to seed the registry", () => {
    const before = makeGame();
    const after = addCard(before, cid(1), "red", "redReserve");
    const result = { ok: true as const, value: { state: after, aggregateChanged: true, events: [], draftChanges: [], roundRecords: [], seed: "s", redactEnvelope: false } };
    expect(() => checkConservation({ index: 0, before, cmd: { type: "startGame" }, result })).not.toThrow();
  });

  test("a seeded pack game keeps conservation after every command", () => {
    const created = decide(null, cmd({ type: "createGame", gameId: GAME_ID, roomCode: "BCDF", hostId: HOST_UID, hostPlayerId: pid(0), hostName: "Host" }), ctxFor({ actor: host }));
    if (!created.ok) throw new Error("createGame rejected");
    const picks = Array.from({ length: 1500 }, () => ({ kind: "legal" as const, pick: 0 }));
    const trace = runScenario(decide, created.value.state, picks, { seed: 3, table: enumerators, drive: progressDriver("3", 4, enumerators, true) });
    expect((trace.states.at(-1) as Game).phase).toBe("FINISHED");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V5: the no-repeat envelope at the default targets.

describe("red no-repeat envelope (HLD 3.4, gameplay.md)", () => {
  test.each([
    [4, 8, 29, 115],
    [5, 7, 31, 159],
    [6, 6, 31, 197],
  ])("%i/T%i: a full record (%i rounds) uses %i unique red texts with no repeat", (n, target, roundCount, unique) => {
    assertProperty(fc.property(fc.integer(), (seed) => {
      const run = playRecord("family", n, seed);
      expect(run.state.phase).toBe("FINISHED");
      expect(run.state.target).toBe(target);
      expect(run.rounds).toHaveLength(roundCount);
      expect(repeats(run.rounds)).toEqual([]);
      expect(uniqueCount(run)).toBe(unique);
    }), env());
  });

  test("3/T8: the record is 22 rounds (65 unique of 180), pinned at a seed that reaches it", () => {
    const record = playRecord("family", 3, 1);
    expect(record.state.phase).toBe("FINISHED");
    expect(record.rounds).toHaveLength(22);
    expect(repeats(record.rounds)).toEqual([]);
    expect(uniqueCount(record)).toBe(65);
  });

  test("3/T8: whatever the first judge, every seed keeps the played texts unique for the game's full length", () => {
    assertProperty(fc.property(fc.integer(), (seed) => {
      const run = playRecord("family", 3, seed);
      expect(run.state.phase).toBe("FINISHED");
      expect([21, 22]).toContain(run.rounds.length); // one first judge lets a player reach 8 in round 21; the supply still covers it
      expect(repeats(run.rounds)).toEqual([]);
      expect(uniqueCount(run)).toBe(21 + 2 * run.rounds.length);
    }), env());
  });

  test("7/T5: no repeat through round 28; the final round's top-up is where the three repeats land", () => {
    assertProperty(fc.property(fc.integer(), (seed) => {
      const partial = playRecord("family", 7, seed, { maxRounds: 28 });
      expect(partial.state.phase).toBe("PLAYING");
      expect(new Set([...partial.rounds.flatMap((r) => r.plays), ...partial.hands]).size).toBe(217); // 49 dealt + 28 × 6 drawn, all distinct
      const run = playRecord("family", 7, seed);
      expect(run.state.phase).toBe("FINISHED");
      expect(run.rounds).toHaveLength(29);
      expect(repeats(run.rounds)).toEqual([]); // no played card text ever repeats
      expect(uniqueCount(run)).toBe(220); // 223 draws from a 220-card supply: the final round's top-up repeats 3
    }), env());
  });

  test("10/T4: the record is 31 rounds; no repeat through round 20, repeats from round 21's top-up", () => {
    const through20 = playRecord("family", 10, 1, { maxRounds: 20 });
    expect(through20.state.phase).toBe("PLAYING");
    expect(new Set([...through20.rounds.flatMap((r) => r.plays), ...through20.hands]).size).toBe(250); // 70 dealt + 20 × 9 drawn, all distinct
    const through21 = playRecord("family", 10, 1, { maxRounds: 21 });
    expect(new Set([...through21.rounds.flatMap((r) => r.plays), ...through21.hands]).size).toBe(250); // 259 draws: the round-21 top-up repeats 9
    const run = playRecord("family", 10, 1);
    expect(run.state.phase).toBe("FINISHED");
    expect(run.rounds).toHaveLength(31);
    expect(uniqueCount(run)).toBe(250);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V6/V8: determinism, ids from the mint, and no redacted envelope at startGame.

describe("determinism and the mint (E5, E8, X3)", () => {
  const textual = (g: Game): unknown => ({
    reserve: g.pools.redReserve?.map((id) => textOf(g, id)),
    green: g.pools.greenDeck.map((id) => textOf(g, id)),
    deck: g.pools.redDeck.map((id) => textOf(g, id)),
    hands: g.players.map((p) => p.hand.map((id) => textOf(g, id))),
  });

  test.each(["family" as const, "adult" as const])("same seed and pack give the same deal texts; another mint changes only the ids", (pack) => {
    const a = writeThrough(pack, 3, 7, 1000);
    const b = writeThrough(pack, 3, 7, 40000);
    expect(textual(a.state)).toEqual(textual(b.state));
    expect(Object.keys(a.state.cards).some((id) => Object.hasOwn(b.state.cards, id))).toBe(false);
  });

  test("startGame is not redacted and takes its ids from the mint, not the rng", () => {
    const rng = recordingRng("pack-envelope");
    const v = accepted(lobby("family", 3), { type: "startGame" }, ctxFor({ rng, mintId: counterMintId(5000) }));
    expect(v.redactEnvelope).toBe(false);
    expect(rng.log).toEqual([]); // the seeded rng supplies no id and no shuffle
    expect(Object.keys(v.state.cards).sort()).toEqual(Array.from({ length: 270 }, (_, k) => cid(5000 + k)).sort());
  });

  test("the same seed with a different mint gives disjoint pack ids", () => {
    const a = startState("family", 3, ctxFor({ rng: makeRng("pack-ids"), mintId: counterMintId(5000) }));
    const b = startState("family", 3, ctxFor({ rng: makeRng("pack-ids"), mintId: counterMintId(40000) }));
    expect(Object.keys(a.cards).some((id) => Object.hasOwn(b.cards, id))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V7: no origin marker anywhere; family and adult early play are indistinguishable in text.

describe("no per-card origin marker (E8)", () => {
  const textual = (g: Game, value: unknown): unknown => {
    if (typeof value === "string") return g.cards[value]?.text ?? value;
    if (Array.isArray(value)) return value.map((v) => textual(g, v));
    if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, textual(g, v)]));
    return value;
  };
  const projectAll = (g: Game): unknown => { const project = makeProjector(g); return viewersOf(g).map((t) => textual(g, project(t.viewer))); };
  /** Drop `settings.pack` wherever it appears, so the rest of two views can be compared. */
  const withoutPack = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(withoutPack);
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "pack").map(([k, x]) => [k, withoutPack(x)]));
    return v;
  };
  const spectatorPack = (g: Game): string => { const project = makeProjector(g); const v = project({ kind: "spectator", uid: null, isHost: false }); if (v.kind !== "live") throw new Error("a spectator view of a live game is departed"); return v.settings.pack; };

  test("every registry card is exactly {kind, text}", () => {
    const run = playRecord("adult", 3, 9, { maxRounds: 2 });
    for (const card of Object.values(run.state.cards)) expect(Object.keys(card).sort()).toEqual(["kind", "text"]);
  });

  test("settings.pack is inert after startGame: no event, round record or card reads it; the view does project it", () => {
    const family = playRecord("family", 3, 9, { maxRounds: 1 });
    const swapped: Game = { ...family.state, settings: { ...family.state.settings, pack: "adult" } };
    expect(spectatorPack(swapped)).toBe("adult");
    expect(spectatorPack(family.state)).toBe("family");
    // The views differ only in the public setting; nothing else in the view, no card text included, reads it.
    expect(withoutPack(projectAll(swapped))).toEqual(withoutPack(projectAll(family.state)));

    // One more round from the same state, once with each pack value: the events and records are identical.
    const round = (state: Game, pack: PackId): { state: Game; events: DomainEvent[]; records: RoundRecord[] } => {
      let g: Game = { ...state, settings: { ...state.settings, pack } };
      const events: DomainEvent[] = [];
      const records: RoundRecord[] = [];
      const judge = g.round?.judgeId;
      for (const p of [...g.players].sort((a, b) => a.joinOrder - b.joinOrder)) {
        const r = g.round;
        if (r === null || r.phase !== "SUBMITTING" || p.id === judge || p.status !== "active") continue;
        const v = accepted(g, { type: "confirmSubmission", cardId: p.hand[0], expectedVersion: r.changedAtVersion }, ctxFor({ rng: makeRng(`inert:${r.number}:${p.joinOrder}`), mintId: counterMintId(9000), actor: seat(p.joinOrder) }));
        events.push(...v.events);
        g = v.state;
      }
      const closed = g.round;
      if (closed === null || closed.phase !== "JUDGING") throw new Error("the round did not close");
      const v = accepted(g, { type: "pickWinner", submissionId: closed.revealOrder?.[0] ?? "", expectedVersion: closed.changedAtVersion }, ctxFor({ rng: makeRng(`inert:pick:${closed.number}`), mintId: counterMintId(9000), actor: seat(g.players.find((p) => p.id === closed.judgeId)?.joinOrder ?? 0) }));
      events.push(...v.events);
      records.push(...v.roundRecords);
      return { state: v.state, events, records };
    };
    const asFamily = round(family.state, "family");
    const asAdult = round(family.state, "adult");
    expect(asAdult.events).toEqual(asFamily.events);
    expect(asAdult.records).toEqual(asFamily.records);
    expect(withoutPack(projectAll(asAdult.state))).toEqual(withoutPack(projectAll(asFamily.state)));
  });

  test("no command after startGame mints pack cards: finishWriting adds only the drafts, play adds nothing", () => {
    const run = playRecord("family", 3, 9, { maxRounds: 2 });
    expect(run.added.slice(0, 3)).toEqual([10, 10, 10]);
    expect(run.added.slice(3).every((n) => n === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V9: the aggregate size after startGame.

describe("aggregate size (ST6)", () => {
  test.each([
    ["family" as const, 270],
    ["adult" as const, 370],
  ])("%s: %i minted cards stay far under the store budget", (pack, cards) => {
    const g = startState(pack, 10);
    const bytes = new TextEncoder().encode(JSON.stringify(g)).length;
    const estimate = Math.ceil(1.15 * bytes);
    console.log(`${pack}: ${cards} cards, ${bytes} utf8 bytes, ${estimate} store bytes`);
    expect(estimate).toBeLessThan(100 * 1024);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// V10: a late joiner on a pack game writes red only.

describe("late joiner on a pack game (9.4, X7)", () => {
  test("a joiner in WRITING and in PLAYING is asked for 10 red and no green", () => {
    const writing = startState("family", 4);
    const inWriting = accepted(writing, { type: "join", playerId: pid(4), name: "Eve" }, ctxFor({ actor: seat(4), mintId: counterMintId(9000) })).state;
    expect(inWriting.players.find((p) => p.id === pid(4))?.writeTarget).toEqual({ red: 10, green: 0 });

    const run = writeThrough("family", 3, 11);
    const joined = accepted(run.state, { type: "join", playerId: pid(3), name: "Dee" }, ctxFor({ actor: seat(3), mintId: run.mint })).state;
    expect(joined.players.find((p) => p.id === pid(3))?.writeTarget).toEqual({ red: 10, green: 0 });
    const drafts = { [pid(3)]: { red: writtenTexts(11, 3), green: [] } };
    const done = accepted(joined, { type: "finishWriting" }, ctxFor({ actor: seat(3), mintId: run.mint, drafts: drafts as GameDrafts }));
    const before = Object.keys(joined.cards).length;
    const added = Object.keys(done.state.cards).length - before;
    expect(added).toBe(10);
    const newIds = Object.keys(done.state.cards).filter((id) => !Object.hasOwn(joined.cards, id));
    for (const id of newIds) expect(done.state.cards[id]?.kind).toBe("red");
  });
});

