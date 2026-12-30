// #27: GameView, ViewDoc and RoundDoc strict and loose schemas (LLD 5 2.5; LLD 2 4.1, 4.2, 7.1).
import { describe, expect, test } from "bun:test";
import * as contracts from "../src";
import {
  DEPARTED_REASONS, GameViewLooseSchema, PAUSE_CAUSES, GameViewSchema, PHASES, PLAYER_STATUSES, ROUND_PHASES, RoundDocLooseSchema, RoundDocSchema,
  ProfanitySchema, SettingsSchema, SpectatorsSchema, TALK_EMOTES, TargetOverrideSchema, VariantsSchema, ViewDocLooseSchema, ViewDocSchema, YOU_TURNS, makeViewSchemas,
} from "../src";
import type { GameView, GameViewLoose, RoundDoc, ViewDoc } from "../src";
import { C, GID, gameViews, roundDocs, viewDocs } from "./fixtures/view";

type Json = Record<string, unknown>;
interface Parser { safeParse(v: unknown): { success: boolean; error?: { issues: unknown[] } } }
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>(): void => undefined;

// V13: the strict view is a discriminated union on `audience`; the strict type is assignable to the loose one.
assertType<Equal<GameView["audience"], "spectator" | "host" | "player" | "departed">>();
assertType<GameView extends GameViewLoose ? true : false>();
assertType<Equal<ViewDoc["schema"], 1>>();
assertType<Equal<RoundDoc["redacted"], boolean>>();
// Every enum position EnumKey names is widened in the loose type. Dropping `pack` (or any other) from EnumKey fails here.
type LiveLoose = Extract<GameViewLoose, { kind: "live" }>;
type PlayerLoose = Extract<GameViewLoose, { audience: "player" }>;
type DepartedLoose = Extract<GameViewLoose, { kind: "departed" }>;
assertType<Equal<LiveLoose["phase"], string>>();
assertType<Equal<LiveLoose["settings"]["profanity"], string>>();
assertType<Equal<LiveLoose["settings"]["pack"], string>>();
assertType<Equal<LiveLoose["players"][number]["status"], string>>();
assertType<Equal<LiveLoose["players"][number]["talk"], string | null>>();
assertType<Equal<PlayerLoose["you"]["turn"], string>>();
assertType<Equal<NonNullable<LiveLoose["pause"]>["cause"], string>>();
assertType<Equal<PlayerLoose["you"]["status"], string>>();
assertType<Equal<DepartedLoose["reason"], string>>();

interface Target { name: string; strict: Parser; loose: Parser; docs: Record<string, Json> }
const targets: Target[] = [
  { name: "GameView", strict: GameViewSchema, loose: GameViewLooseSchema, docs: gameViews },
  { name: "ViewDoc", strict: ViewDocSchema, loose: ViewDocLooseSchema, docs: viewDocs },
  { name: "RoundDoc", strict: RoundDocSchema, loose: RoundDocLooseSchema, docs: roundDocs },
];
const clone = <T>(v: T): T => structuredClone(v);
const ok = (s: Parser, v: unknown): boolean => s.safeParse(v).success;

type Path = (string | number)[];
const RECORDS = new Set(["you.myVotes"]); // a record's keys are data, not schema keys
const norm = (p: Path): string => p.map((s) => (typeof s === "number" ? "[]" : s)).join(".").replace(/\.\[\]/g, "[]");
const get = (root: unknown, p: Path): unknown => p.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], root);
const setAt = <T>(root: T, p: Path, v: unknown): T => {
  const c = clone(root);
  if (p.length === 0) return v as T;
  (get(c, p.slice(0, -1)) as Record<string | number, unknown>)[p[p.length - 1] as string | number] = v;
  return c;
};
const del = <T>(root: T, p: Path): T => {
  const c = clone(root);
  delete (get(c, p.slice(0, -1)) as Record<string, unknown>)[p[p.length - 1] as string];
  return c;
};
/** Every object node (not arrays, not records) with its path. */
function objectPaths(v: unknown, p: Path = [], inView = false): Path[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => objectPaths(x, [...p, i], inView));
  if (v === null || typeof v !== "object") return [];
  if (RECORDS.has(viewNorm(p))) return [];
  return [p, ...Object.entries(v).flatMap(([k, x]) => objectPaths(x, [...p, k], inView))];
}
/** ViewDoc paths below `view` are reported as GameView paths so one allowlist serves both. */
const viewNorm = (p: Path): string => norm(p[0] === "view" && p.length > 1 ? p.slice(1) : p);

const OPTIONAL_KEYS = new Set(["draft", "draftSeq", "host(player)"]);
// #126: a view doc stored before PROJECTOR_REV 4 has no players[].departure; the web (loose) reads it as null, the server (strict) requires it.
// #129: likewise `pause` before PROJECTOR_REV 5. #132: likewise players[].progress before PROJECTOR_REV 6.
const LOOSE_ONLY_OPTIONAL = new Set(["players[].departure", "pause", "players[].progress", "players[].talk"]);
const optionalKey = (root: Json, p: Path): string => {
  const last = p[p.length - 1];
  const parent = get(root, p.slice(0, -1)) as Json;
  if (last === "host" && parent["audience"] === "player") return "host(player)";
  return p.length === 1 && typeof last === "string" ? last : "";
};

describe("V1 valid fixtures parse strict and loose", () => {
  for (const t of targets) {
    for (const [name, doc] of Object.entries(t.docs)) {
      test(`${t.name} ${name}`, () => {
        expect(t.strict.safeParse(doc).error?.issues ?? []).toEqual([]);
        expect(t.loose.safeParse(doc).error?.issues ?? []).toEqual([]);
      });
    }
  }
  test("the factory returns both schema sets from one definition", () => {
    const s = makeViewSchemas("strict");
    const l = makeViewSchemas("loose");
    expect(ok(s.GameView, gameViews["host"])).toBe(true);
    expect(ok(l.RoundDoc, roundDocs["plain"])).toBe(true);
    expect(ok(s.ViewDoc, { ...viewDocs["spectator"], extra: 1 })).toBe(false);
    expect(ok(l.ViewDoc, { ...viewDocs["spectator"], extra: 1 })).toBe(true);
  });
});

describe("V2 fixtures exercise every nullable", () => {
  const NULLABLE = [
    "round.judgeId", "round.reveal", "round.reveal[].pitch", "writeCounts", "players[].cardsLeft", "players[].departure", "players[].progress", "players[].talk", "pause", "awards", "winnerId", "settings.targetOverride",
    "you.yourSubmission", "you.yourSubmission.pitch", "you.writeTarget", "you.cardsLeft", "host.writeCountsOverride", "view", "draft", "green.text",
    "plays[].text", "plays[].pitch",
  ];
  const seen = new Map<string, Set<boolean>>();
  const walk = (v: unknown, p: Path): void => {
    const key = viewNorm(p);
    if (Array.isArray(v)) { seen.set(key, (seen.get(key) ?? new Set()).add(false)); return v.forEach((x, i) => walk(x, [...p, i])); }
    if (v === null) { seen.set(key, (seen.get(key) ?? new Set()).add(true)); return; }
    if (typeof v !== "object") { seen.set(key, (seen.get(key) ?? new Set()).add(false)); return; }
    seen.set(key, (seen.get(key) ?? new Set()).add(false));
    if (RECORDS.has(key)) return;
    for (const [k, x] of Object.entries(v)) walk(x, [...p, k]);
  };
  for (const t of targets) for (const d of Object.values(t.docs)) walk(d, []);
  for (const path of NULLABLE) {
    test(`${path} is seen null and non-null`, () => {
      expect([...(seen.get(path) ?? [])].sort()).toEqual([false, true]);
    });
  }
  test("reveal is also seen as an empty array", () => {
    expect(Object.values(gameViews).some((v) => Array.isArray((v["round"] as Json | null)?.["reveal"]) && ((v["round"] as Json)["reveal"] as unknown[]).length === 0)).toBe(true);
  });
  test("ids are valid and fixtures contain no UUID literal", () => {
    expect(GID).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(JSON.stringify([gameViews, viewDocs, roundDocs])).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
});

describe("V3 strict rejects an extra key at every object path, loose accepts it", () => {
  for (const t of targets) {
    for (const [name, doc] of Object.entries(t.docs)) {
      test(`${t.name} ${name}`, () => {
        const paths = objectPaths(doc);
        expect(paths.length).toBeGreaterThan(0);
        for (const p of paths) {
          const mutated = setAt(doc, [...p, "zzExtra"], 1);
          expect([p.join("."), ok(t.strict, mutated)]).toEqual([p.join("."), false]);
          expect([p.join("."), ok(t.loose, mutated)]).toEqual([p.join("."), true]);
        }
      });
    }
  }
});

describe("V4 a missing key fails both modes unless it is a named optional", () => {
  const seenOptional = new Set<string>();
  for (const t of targets) {
    for (const [name, doc] of Object.entries(t.docs)) {
      test(`${t.name} ${name}`, () => {
        for (const p of objectPaths(doc)) {
          for (const k of Object.keys(get(doc, p) as Json)) {
            const path = [...p, k];
            const mutated = del(doc, path);
            const opt = OPTIONAL_KEYS.has(optionalKey(doc, path));
            if (opt) seenOptional.add(optionalKey(doc, path));
            const looseOnly = LOOSE_ONLY_OPTIONAL.has(viewNorm(path));
            expect([path.join("."), ok(t.strict, mutated)]).toEqual([path.join("."), opt]);
            expect([path.join("."), ok(t.loose, mutated)]).toEqual([path.join("."), opt || looseOnly]);
          }
        }
      });
    }
  }
  test("every named optional was exercised", () => {
    // runs after the sweeps above (bun runs tests in file order)
    expect([...seenOptional].sort()).toEqual([...OPTIONAL_KEYS].sort());
  });
  test("draft is optional and nullable: absent, null and present all parse", () => {
    const d = viewDocs["playerWithDraft"]!;
    expect(ok(ViewDocSchema, del(del(d, ["draft"]), ["draftSeq"]))).toBe(true);
    expect(ok(ViewDocSchema, setAt(d, ["draft"], null))).toBe(true);
    expect(ok(ViewDocSchema, setAt(d, ["draft"], undefined))).toBe(true);
  });
  test("an explicit undefined for host (omitted-not-undefined is the writer's rule; the schema tolerates absent only)", () => {
    expect(ok(GameViewSchema, del(gameViews["playerSubmission"], ["host"]))).toBe(true);
  });
});

describe("V5 strict rejects fields that belong to the Engine and never to a view (PJ7)", () => {
  const where: [string, string, Path][] = [
    ["spectatorJudging", "top level", []], ["spectatorJudging", "players[]", ["players", 0]], ["spectatorJudging", "round", ["round"]],
    ["spectatorJudging", "reveal[]", ["round", "reveal", 0]], ["player", "you", ["you"]], ["host", "host", ["host"]], ["departed", "departed", []],
  ];
  for (const key of ["uid", "hostId", "scorePile", "seed", "episode", "powerUsage"]) {
    for (const [name, label, p] of where) {
      if (key === "powerUsage" && label === "you") continue; // own powerUsage is a required you field
      test(`${key} in ${name} ${label}`, () => {
        const mutated = setAt(gameViews[name], [...p, key], key === "uid" ? "u" : []);
        expect(ok(GameViewSchema, mutated)).toBe(false);
      });
    }
  }
  test("another player's powerUsage and a raw uid fail in players[]", () => {
    expect(ok(GameViewSchema, setAt(gameViews["spectatorLobby"], ["players", 1, "powerUsage"], { writeIn: false, redraw: false }))).toBe(false);
    expect(ok(GameViewSchema, setAt(gameViews["spectatorLobby"], ["players", 1, "uid"], "seat:x"))).toBe(false);
  });
});

describe("V7 enums: loose accepts unknown strings, strict rejects; literals stay exact", () => {
  const enumPaths: [string, string, Path][] = [
    ["phase", "spectatorLobby", ["phase"]], ["status in players[]", "spectatorLobby", ["players", 0, "status"]],
    ["round phase", "spectatorJudging", ["round", "phase"]], ["profanity", "spectatorLobby", ["settings", "profanity"]],
    ["pack", "spectatorLobby", ["settings", "pack"]],
    ["you.turn", "player", ["you", "turn"]], ["you.status", "player", ["you", "status"]], ["departed reason", "departed", ["reason"]],
    ["players[].talk", "spectatorJudging", ["players", 1, "talk"]],
  ];
  for (const [label, name, p] of enumPaths) {
    test(`${label}: future value`, () => {
      const m = setAt(gameViews[name], p, "future_value");
      expect(ok(GameViewSchema, m)).toBe(false);
      expect(ok(GameViewLooseSchema, m)).toBe(true);
    });
    test(`${label}: also loose-parsed inside a ViewDoc`, () => {
      const m = setAt({ ...viewDocs["spectator"], view: gameViews[name] }, ["view", ...p], "future_value");
      expect(ok(ViewDocSchema, m)).toBe(false);
      expect(ok(ViewDocLooseSchema, m)).toBe(true);
    });
    test(`${label}: a non-string still fails loose`, () => {
      expect(ok(GameViewLooseSchema, setAt(gameViews[name], p, 5))).toBe(false);
    });
  }
  test("the audience, kind and schema literals are exact in both modes", () => {
    for (const bad of ["future", "Spectator", ""]) {
      expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["audience"], bad))).toBe(false);
      expect(ok(GameViewSchema, setAt(gameViews["spectatorLobby"], ["audience"], bad))).toBe(false);
    }
    expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["kind"], "dead"))).toBe(false);
    expect(ok(GameViewLooseSchema, setAt(gameViews["departed"], ["kind"], "live"))).toBe(false);
    expect(ok(ViewDocLooseSchema, setAt(viewDocs["spectator"], ["schema"], 2))).toBe(false);
    expect(ok(RoundDocLooseSchema, setAt(roundDocs["plain"], ["schema"], 2))).toBe(false);
    expect(ok(ViewDocSchema, setAt(viewDocs["spectator"], ["schema"], 2))).toBe(false);
  });
  test("a bad id, a wrong number and a missing key still fail loose", () => {
    expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["gameId"], "short"))).toBe(false);
    expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["version"], 1.5))).toBe(false);
  });
});

describe("V8 enum tuples", () => {
  test("YOU_TURNS are the eleven LLD 2 4.4 values in order", () => {
    expect([...YOU_TURNS]).toEqual(["lobby", "write", "ready", "submit", "submitted", "judge", "judge_wait", "wait", "sit_out", "paused", "over"]);
  });
  test("the other tuples", () => {
    expect([...PHASES]).toEqual(["LOBBY", "WRITING", "PLAYING", "FINISHED", "ENDED"]);
    expect([...PLAYER_STATUSES]).toEqual(["writing", "ready", "active", "left", "removed"]);
    expect([...ROUND_PHASES]).toEqual(["SUBMITTING", "JUDGING"]);
    expect([...DEPARTED_REASONS]).toEqual(["left", "removed", "gone"]);
  });
  test("every YouTurn parses strict in you.turn, and nothing else does", () => {
    for (const turn of YOU_TURNS) expect(ok(GameViewSchema, setAt(gameViews["player"], ["you", "turn"], turn))).toBe(true);
    expect(ok(GameViewSchema, setAt(gameViews["player"], ["you", "turn"], "sitting_out"))).toBe(false);
  });
});

describe("V9 PublicSettings is Settings minus writeCountsOverride", () => {
  const samples: Record<string, unknown[]> = {
    targetOverride: [null, 1, 2, 10, 11, 2.5, "3"],
    profanity: ["on", "off", "ON", null, 1],
    pack: ["family", "adult", "teen", "FAMILY", "", null, 1],
    variants: [{ pitch: true, writeIn: false, redraw: true, peoplesChoice: false }, { pitch: true }, {}, null, { pitch: true, writeIn: true, redraw: true, peoplesChoice: true, x: 1 }],
    spectators: [{ enabled: true, vote: false }, { enabled: true }, null, { enabled: "y", vote: true }],
  };
  const keys = Object.keys(SettingsSchema.shape).filter((k) => k !== "writeCountsOverride");
  test("the key sets agree", () => {
    expect(Object.keys(samples).sort()).toEqual([...keys].sort());
    const s = (gameViews["spectatorJudging"] as Json)["settings"] as Json;
    expect(Object.keys(s).sort()).toEqual([...keys].sort());
    expect(ok(GameViewSchema, setAt(gameViews["spectatorJudging"], ["settings", "writeCountsOverride"], null))).toBe(false);
  });
  for (const k of keys) {
    test(`${k} accepts exactly what SettingsSchema accepts`, () => {
      const field = (SettingsSchema.shape as Record<string, Parser>)[k]!;
      for (const v of samples[k]!) {
        // SettingsSchema's objects strip unknown keys; the strict view rejects them, so compare against the strict form of the same input
        const hasUnknown = typeof v === "object" && v !== null && "x" in v;
        const expected = hasUnknown ? false : field.safeParse(v).success;
        expect([k, JSON.stringify(v), ok(GameViewSchema, setAt(gameViews["spectatorJudging"], ["settings", k], v))]).toEqual([k, JSON.stringify(v), expected]);
      }
    });
  }
});

describe("V10 numeric and key rules", () => {
  const bad: [string, string, Path, unknown][] = [
    ["version", "spectatorLobby", ["version"], -1], ["version", "spectatorLobby", ["version"], 1.5],
    ["resolved", "spectatorLobby", ["resolved"], -1], ["target", "spectatorLobby", ["target"], 0],
    ["score", "spectatorLobby", ["players", 0, "score"], -1], ["joinOrder", "spectatorLobby", ["players", 0, "joinOrder"], -1],
    ["cardsLeft", "spectatorLobby", ["players", 0, "cardsLeft", "red"], -1], ["writeCounts", "spectatorJudging", ["writeCounts", "red"], 1.5],
    ["round.number", "spectatorJudging", ["round", "number"], 0], ["rank 0", "spectatorFinished", ["awards", "podium", 0, "rank"], 0],
    ["rank 4", "spectatorFinished", ["awards", "podium", 0, "rank"], 4], ["podium round", "spectatorFinished", ["awards", "podium", 0, "round"], 0],
    ["votes", "spectatorFinished", ["awards", "podium", 0, "votes"], -1], ["player id", "spectatorLobby", ["players", 0, "id"], "p_AAAAAAAA"],
    ["card id", "spectatorJudging", ["round", "green", "id"], "c_short"], ["gameId", "spectatorLobby", ["gameId"], "short"],
    ["myVotes key 0", "playerWithHost", ["you", "myVotes"], { "0": C(5) }], ["myVotes key text", "playerWithHost", ["you", "myVotes"], { x: C(5) }],
    ["myVotes key leading zero", "playerWithHost", ["you", "myVotes"], { "01": C(5) }], ["myVotes value", "playerWithHost", ["you", "myVotes"], { "1": "nope" }],
    ["playability.n", "host", ["host", "playability", "n"], -1], ["roomCode", "host", ["host", "roomCode"], "ABCD"],
    ["writeTarget", "playerWithHost", ["you", "writeTarget", "green"], -1], ["targetOverride range", "spectatorJudging", ["settings", "targetOverride"], 11],
  ];
  for (const [label, name, p, v] of bad) {
    test(`${label} = ${JSON.stringify(v)} fails strict and loose`, () => {
      const m = setAt(gameViews[name], p, v);
      expect(ok(GameViewSchema, m)).toBe(false);
      expect(ok(GameViewLooseSchema, m)).toBe(false);
    });
  }
  test("boundaries that are valid", () => {
    for (const [name, p, v] of [
      ["spectatorLobby", ["version"], 0], ["spectatorFinished", ["awards", "podium", 0, "rank"], 2], ["spectatorLobby", ["resolved"], 0],
      ["playerWithHost", ["you", "myVotes"], { "12": C(5) }], ["spectatorLobby", ["players", 0, "score"], 0],
    ] as [string, Path, unknown][]) {
      expect(ok(GameViewSchema, setAt(gameViews[name], p, v))).toBe(true);
    }
  });
  test("room codes are canonical: lowercase and padded codes are rejected, strict and loose", () => {
    for (const [name, p] of [["host", ["host", "roomCode"]], ["player", ["you", "roomCode"]]] as [string, Path][]) {
      for (const bad of ["bcdf", " BCDF", "BCDF ", "bcdf\n", "BCD", "BCDFG", "ABCD"]) {
        const m = setAt(gameViews[name], p, bad);
        expect([bad, ok(GameViewSchema, m)]).toEqual([bad, false]);
        expect([bad, ok(GameViewLooseSchema, m)]).toEqual([bad, false]);
      }
    }
  });
  test("ViewDoc and RoundDoc numbers", () => {
    expect(ok(ViewDocSchema, setAt(viewDocs["spectator"], ["viewsRev"], -1))).toBe(false);
    expect(ok(ViewDocSchema, setAt(viewDocs["spectator"], ["generatedAt"], 1.5))).toBe(false);
    expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["round"], 0))).toBe(false);
    expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["resolvedAt"], -1))).toBe(false);
  });
  test("view is null only as a value, never absent; draft shapes are exact", () => {
    expect(ok(ViewDocSchema, del(viewDocs["spectatorDisabled"], ["view"]))).toBe(false);
    expect(ok(ViewDocSchema, setAt(viewDocs["playerWithDraft"], ["draft"], { red: ["a"] }))).toBe(false);
    expect(ok(ViewDocSchema, setAt(viewDocs["playerWithDraft"], ["draft"], { red: [1], green: [] }))).toBe(false);
  });
});

describe("V11 RoundDoc carries no player-keyed secrets", () => {
  for (const key of ["writeIn", "votes", "hand", "draft", "name"]) {
    test(`strict rejects ${key} at the top and in plays[]`, () => {
      expect(ok(RoundDocSchema, setAt(roundDocs["plain"], [key], 1))).toBe(false);
      expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["plays", 0, key], 1))).toBe(false);
    });
  }
  test("plays[].pitch is a string or null, text a string or null", () => {
    expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["plays", 0, "pitch"], 3))).toBe(false);
    expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["plays", 0, "text"], 3))).toBe(false);
  });
});

describe("V12 export surface", () => {
  test("the index exports the schemas, the factory and the enum tuples", () => {
    for (const n of [
      "makeViewSchemas", "GameViewSchema", "ViewDocSchema", "RoundDocSchema", "GameViewLooseSchema", "ViewDocLooseSchema", "RoundDocLooseSchema",
      "PHASES", "PLAYER_STATUSES", "ROUND_PHASES", "YOU_TURNS", "DEPARTED_REASONS", "PhaseSchema", "PlayerStatusSchema", "RoundPhaseSchema",
      "YouTurnSchema", "DepartedReasonSchema", "DraftSchema", "TALK_EMOTES", "TalkEmoteSchema",
    ]) expect([n, n in contracts]).toEqual([n, true]);
  });
  test("the enum schemas accept exactly their tuples", () => {
    for (const [schema, tuple] of [
      [contracts.PhaseSchema, PHASES], [contracts.PlayerStatusSchema, PLAYER_STATUSES], [contracts.RoundPhaseSchema, ROUND_PHASES],
      [contracts.YouTurnSchema, YOU_TURNS], [contracts.DepartedReasonSchema, DEPARTED_REASONS],
    ] as const) {
      for (const v of tuple) expect(schema.safeParse(v).success).toBe(true);
      expect(schema.safeParse("nope").success).toBe(false);
    }
  });
  test("DraftSchema is the viewer's draft shape", () => {
    expect(contracts.DraftSchema.safeParse({ red: ["a"], green: [] }).success).toBe(true);
    expect(contracts.DraftSchema.safeParse({ red: ["a"] }).success).toBe(false);
  });
});

// #262 M10 10.1 (LLD 8 section 5.1): Draft gains optional shared; absent still parses.
describe("V10 Draft.shared", () => {
  test("DraftSchema accepts absent or a string array, and rejects wrong types and extra keys", () => {
    expect(contracts.DraftSchema.safeParse({ red: ["a"], green: [] }).success).toBe(true);
    expect(contracts.DraftSchema.safeParse({ red: ["a"], green: [], shared: [] }).success).toBe(true);
    expect(contracts.DraftSchema.safeParse({ red: ["a"], green: [], shared: ["saved"] }).success).toBe(true);
    for (const shared of ["x", [1], null, {}]) {
      expect([JSON.stringify(shared), contracts.DraftSchema.safeParse({ red: [], green: [], shared }).success]).toEqual([JSON.stringify(shared), false]);
    }
    expect(contracts.DraftSchema.safeParse({ red: [], green: [], shared: [], extra: 1 }).success).toBe(false);
  });
  test("strict and loose ViewDoc draft regions accept optional shared; absent still parses; wrong type fails both", () => {
    const d = viewDocs["playerWithDraft"]!;
    for (const schema of [ViewDocSchema, ViewDocLooseSchema]) {
      expect(ok(schema, d)).toBe(true);
      expect(ok(schema, setAt(d, ["draft"], { red: ["a"], green: [], shared: ["saved"] }))).toBe(true);
      expect(ok(schema, setAt(d, ["draft"], { red: ["a"], green: [], shared: "x" }))).toBe(false);
      expect(ok(schema, setAt(d, ["draft"], { red: ["a"], green: [], shared: [1] }))).toBe(false);
    }
    expect(ok(ViewDocSchema, setAt(d, ["draft"], { red: ["a"], green: [], extra: 1 }))).toBe(false);
  });
});

describe("C5/C6 PublicSettings pack", () => {
  const live = (): [string, Json][] => Object.entries(gameViews).filter(([, v]) => v["kind"] === "live") as [string, Json][];
  test("C5 every live arm requires pack; the departed arm carries no settings", () => {
    expect(live().length).toBeGreaterThan(0);
    for (const [name, doc] of live()) {
      expect([name, (doc["settings"] as Json)["pack"]]).toEqual([name, "family"]);
      expect([name, ok(GameViewSchema, del(doc, ["settings", "pack"]))]).toEqual([name, false]);
      expect([name, ok(GameViewLooseSchema, del(doc, ["settings", "pack"]))]).toEqual([name, false]);
    }
    expect(Object.hasOwn(gameViews["departed"] as Json, "settings")).toBe(false);
    expect(ok(GameViewSchema, setAt(gameViews["departed"], ["settings"], { pack: "family" }))).toBe(false);
  });
  test("C6 the strict enum is the settings enum; the loose parser takes any future pack string and added keys", () => {
    const allowed = ["family", "adult"];
    for (const v of ["family", "adult", "future_pack", "FAMILY", "", "x".repeat(100)]) {
      expect(ok(GameViewSchema, setAt(gameViews["spectatorLobby"], ["settings", "pack"], v)), `strict ${v}`).toBe(allowed.includes(v));
      expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["settings", "pack"], v)), `loose ${v}`).toBe(true);
    }
    for (const v of [null, 1, true, ["family"]]) {
      expect(ok(GameViewSchema, setAt(gameViews["spectatorLobby"], ["settings", "pack"], v))).toBe(false);
      expect(ok(GameViewLooseSchema, setAt(gameViews["spectatorLobby"], ["settings", "pack"], v))).toBe(false);
    }
    const extra = setAt(gameViews["spectatorLobby"], ["settings", "futureSetting"], 1);
    expect(ok(GameViewSchema, extra)).toBe(false);
    expect(ok(GameViewLooseSchema, extra)).toBe(true);
  });
});

// The view's settings pieces are declared again in view.ts (strict and loose need their own objects, so the shared schemas of settings.ts cannot be reused as they are). They must accept exactly what
// settings.ts accepts, for every value either side could be given; this pins the two together.
describe("view settings pieces accept what settings.ts accepts", () => {
  const base = gameViews.spectatorJudging as Json;
  const viewWith = (patch: Json): unknown => ({ ...clone(base), settings: { ...(base.settings as Json), ...patch } });
  const bools = (o: Record<string, unknown>): unknown => o;
  test("targetOverride: null, 1, 2 to 10, 11, 2.5, strings", () => {
    for (const v of [null, 1, 2, 3, 9, 10, 11, 0, -1, 2.5, "3", undefined, true]) {
      expect(ok(GameViewSchema, viewWith({ targetOverride: v })), `targetOverride ${String(v)}`).toBe(TargetOverrideSchema.safeParse(v).success);
      expect(ok(GameViewLooseSchema, viewWith({ targetOverride: v })), `loose targetOverride ${String(v)}`).toBe(TargetOverrideSchema.safeParse(v).success);
    }
  });
  test("profanity: strict is the enum of settings.ts; loose takes any string (the loose rule) and nothing else", () => {
    for (const v of ["on", "off", "ON", "maybe", "", null, 1]) {
      expect(ok(GameViewSchema, viewWith({ profanity: v })), `profanity ${String(v)}`).toBe(ProfanitySchema.safeParse(v).success);
      expect(ok(GameViewLooseSchema, viewWith({ profanity: v })), `loose profanity ${String(v)}`).toBe(typeof v === "string");
    }
  });
  test("pack: strict is the enum of settings.ts; loose takes any future string and nothing else", () => {
    for (const v of ["family", "adult", "future_pack", "FAMILY", "", null, 1]) {
      expect(ok(GameViewSchema, viewWith({ pack: v })), `pack ${String(v)}`).toBe(["family", "adult"].includes(v as string));
      expect(ok(GameViewLooseSchema, viewWith({ pack: v })), `loose pack ${String(v)}`).toBe(typeof v === "string");
    }
  });
  test("variants and spectators: every key a boolean, none missing (extra keys are the strict view's own rule)", () => {
    const full = { pitch: true, writeIn: false, redraw: true, peoplesChoice: false };
    const cases: unknown[] = [full, { ...full, pitch: "yes" }, { ...full, redraw: null }, { pitch: true }, {}, null];
    for (const v of cases) expect(ok(GameViewSchema, viewWith({ variants: v })), `variants ${JSON.stringify(v)}`).toBe(VariantsSchema.safeParse(bools(v as Json)).success);
    const sp: unknown[] = [{ enabled: true, vote: false }, { enabled: 1, vote: false }, { enabled: true }, {}, null];
    for (const v of sp) expect(ok(GameViewSchema, viewWith({ spectators: v })), `spectators ${JSON.stringify(v)}`).toBe(SpectatorsSchema.safeParse(v).success);
    expect(ok(GameViewSchema, viewWith({ variants: { ...full, extra: 1 } }))).toBe(false);
    expect(ok(GameViewLooseSchema, viewWith({ variants: { ...full, extra: 1 } }))).toBe(true);
  });
});

describe("#126 players[].departure", () => {
  const at: Path = ["players", 2, "departure"];
  test("strict and loose take null, a round number or null, and withdrawn; bad shapes fail both", () => {
    const doc = gameViews["spectatorLobby"]!;
    for (const v of [null, { round: 1, withdrawn: true }, { round: null, withdrawn: false }]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc, at, v)), ok(GameViewLooseSchema, setAt(doc, at, v))]).toEqual([JSON.stringify(v), true, true]);
    }
    for (const v of [{ round: 0, withdrawn: true }, { round: 1 }, { withdrawn: true }, { round: 1.5, withdrawn: false }, { round: 1, withdrawn: "yes" }, true]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc, at, v)), ok(GameViewLooseSchema, setAt(doc, at, v))]).toEqual([JSON.stringify(v), false, false]);
    }
  });
  test("it follows cardsLeft in schema order", () => {
    const shape = Object.keys((((makeViewSchemas("strict").GameView as unknown as { options: { shape: { players: { element: { shape: Json } } } }[] }).options[0]!).shape.players.element.shape));
    expect(shape[shape.indexOf("cardsLeft") + 1]).toBe("departure");
  });
  test("loose reads a missing departure (a doc written before rev 4) as null; strict rejects it", () => {
    const doc = del(gameViews["spectatorLobby"]!, ["players", 0, "departure"]);
    expect(ok(GameViewSchema, doc)).toBe(false);
    const parsed = GameViewLooseSchema.parse(doc) as Extract<GameViewLoose, { kind: "live" }>;
    expect(parsed.players[0]!.departure).toBeNull();
    expect(parsed.players[2]!.departure).toEqual({ round: 2, withdrawn: true });
  });
});

describe("#129 pause", () => {
  const at: Path = ["pause"];
  const doc = (): Json => gameViews["spectatorLobby"]!;
  test("the causes are too_few_active and too_few_seated", () => {
    expect([...PAUSE_CAUSES]).toEqual(["too_few_active", "too_few_seated"]);
  });
  test("strict and loose take null or a cause with a positive needed; a bad shape fails both, an unknown cause fails strict only", () => {
    for (const v of [null, { cause: "too_few_active", needed: 1 }, { cause: "too_few_seated", needed: 2 }, { cause: "too_few_active", needed: 3 }]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v)), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), true, true]);
    }
    for (const v of [{ cause: "too_few_active", needed: 0 }, { cause: "too_few_active" }, { needed: 1 }, { cause: "too_few_active", needed: 1.5 }, { cause: "too_few_active", needed: 1, who: "p_aaaaaaaa" }, true, 1]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), false]);
    }
    for (const v of [{ cause: "too_few_active", needed: 0 }, { cause: "too_few_active" }, { needed: 1 }, true]) {
      expect([JSON.stringify(v), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), false]);
    }
    const unknown = { cause: "host_paused", needed: 1 };
    expect([ok(GameViewSchema, setAt(doc(), at, unknown)), ok(GameViewLooseSchema, setAt(doc(), at, unknown))]).toEqual([false, true]);
  });
  test("it follows paused in schema order, for every live audience", () => {
    for (const o of (makeViewSchemas("strict").GameView as unknown as { options: { shape: Json }[] }).options.slice(0, 3)) {
      const keys = Object.keys(o.shape);
      expect(keys[keys.indexOf("paused") + 1]).toBe("pause");
    }
  });
  test("loose reads a missing pause (a doc written before rev 5) as null; strict rejects it", () => {
    const missing = del(gameViews["spectatorPausedEmptyReveal"]!, at);
    expect(ok(GameViewSchema, missing)).toBe(false);
    const parsed = GameViewLooseSchema.parse(missing) as LiveLoose;
    expect(parsed.pause).toBeNull();
    expect((GameViewLooseSchema.parse(gameViews["spectatorPausedEmptyReveal"]) as LiveLoose).pause).toEqual({ cause: "too_few_active", needed: 1 });
  });
});

// #132 G5: per-player writing progress, counts only: what each writer has saved and their own target, null when not writing.
describe("#132 players[].progress", () => {
  const at: Path = ["players", 1, "progress"];
  const doc = (): Json => gameViews["spectatorLobby"]!;
  const playerShape = (): string[] => Object.keys((((makeViewSchemas("strict").GameView as unknown as { options: { shape: { players: { element: { shape: Json } } } }[] }).options[0]!).shape.players.element.shape));
  test("strict and loose take null or {saved, target} of non-negative counts; a bad shape or an extra key (a draft) fails strict", () => {
    for (const v of [null, { saved: { red: 0, green: 0 }, target: { red: 10, green: 0 } }, { saved: { red: 4, green: 2 }, target: { red: 10, green: 8 } }]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v)), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), true, true]);
    }
    const bad = [{ saved: { red: -1, green: 0 }, target: { red: 1, green: 0 } }, { saved: { red: 1, green: 0 } }, { target: { red: 1, green: 0 } }, { saved: { red: 1.5, green: 0 }, target: { red: 2, green: 0 } }, { saved: { red: "1", green: 0 }, target: { red: 2, green: 0 } }, 3, true];
    for (const v of bad) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v)), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), false, false]);
    }
    const draft = { saved: { red: 1, green: 0 }, target: { red: 2, green: 0 }, draft: ["secret"] };
    expect(ok(GameViewSchema, setAt(doc(), at, draft))).toBe(false);
  });
  test("progress is right after departure, followed by talk, in schema order", () => {
    expect(playerShape().slice(-4)).toEqual(["cardsLeft", "departure", "progress", "talk"]);
  });
  test("loose reads a missing progress (a doc written before rev 6) as null; strict rejects it", () => {
    const missing = del(doc(), ["players", 0, "progress"]);
    expect(ok(GameViewSchema, missing)).toBe(false);
    const parsed = GameViewLooseSchema.parse(missing) as Extract<GameViewLoose, { kind: "live" }>;
    expect(parsed.players[0]!.progress).toBeNull();
    expect((GameViewLooseSchema.parse(doc()) as Extract<GameViewLoose, { kind: "live" }>).players[0]!.progress).toEqual({ saved: { red: 3, green: 1 }, target: { red: 4, green: 3 } });
  });
});

describe("#167 players[].talk", () => {
  const at: Path = ["players", 1, "talk"];
  const doc = (): Json => gameViews["spectatorJudging"]!;
  test("strict and loose take null or any catalog id; a bad shape fails both, an unknown id fails strict only", () => {
    for (const v of [null, ...TALK_EMOTES]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v)), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), true, true]);
    }
    for (const v of ["Dance", "nice", "", "Nice ", 5, true, {}, []]) {
      expect([JSON.stringify(v), ok(GameViewSchema, setAt(doc(), at, v)), ok(GameViewLooseSchema, setAt(doc(), at, v))]).toEqual([JSON.stringify(v), false, typeof v === "string"]);
    }
  });
  test("loose reads a missing talk (a doc written before rev 7) as null; strict rejects it", () => {
    const missing = del(doc(), ["players", 1, "talk"]);
    expect(ok(GameViewSchema, missing)).toBe(false);
    const parsed = GameViewLooseSchema.parse(missing) as Extract<GameViewLoose, { kind: "live" }>;
    expect(parsed.players[1]!.talk).toBeNull();
    expect((GameViewLooseSchema.parse(doc()) as Extract<GameViewLoose, { kind: "live" }>).players[1]!.talk).toBe("Nice");
  });
  test("RoundDoc gains no talk key", () => {
    expect(ok(RoundDocSchema, setAt(roundDocs["plain"], ["talk"], 1))).toBe(false);
    expect(ok(RoundDocLooseSchema, setAt(roundDocs["plain"], ["talk"], 1))).toBe(true);
    for (const d of Object.values(roundDocs)) expect(JSON.stringify(d)).not.toContain("talk");
  });
});
