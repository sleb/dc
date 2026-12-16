import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { CommandEnvelopeSchema } from "../packages/contracts/src/commands";
import { ViewDocLooseSchema } from "../packages/contracts/src/view";
import { GID, P1, P3, gameViews, roundDocs, viewDocs } from "../packages/contracts/test/fixtures/view";
import { REQUIRES_EXPECTED, checkProject, decodeFirestoreDoc, fsStateIO, main, processAlive } from "./playtest";
import type { PlaytestDeps, StateIO } from "./playtest";
import type { CallResult } from "./staging-client";

// P1 to P9 (issue #111), P10 (#117) and P12 (#131): the seat CLI decides what to send, what to store and what to print, so that is tested here with
// every effect injected. The emulator row (P11) is functions/test-integration/playtest-cli.test.ts.

const SECRETS = {
  debug: "sentinel-debug-token-1",
  appCheck: "sentinel-appcheck-jwt-2",
  custom: "sentinel-custom-token-3",
  id: "sentinel-id-token-4",
  refresh: "sentinel-refresh-token-5",
  refresh2: "sentinel-refresh-token-6",
  secret: "sentinelRejoinSecret22", // 22 base64url characters, as `#k=` requires
  joinKey: "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e",
};
const ALL = Object.values(SECRETS);
/** A version 4 UUID, as the envelope's idempotency key requires. */
const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const PROJECT = "deepcuts-staging";
const DELETE_IDS = {
  projectNumber: "123456789012",
  appId: "1:123456789012:web:sentinel-app-id-7",
  appSuffix: "web:sentinel-app-id-7",
  resourceId: "sentinel-resource-id-8",
  resourceName: "projects/123456789012/apps/1:123456789012:web:sentinel-app-id-7/debugTokens/sentinel-resource-id-8",
};

const ok = (result: unknown): CallResult => ({ ok: true, result });
const joined = ok({ ok: true, gameId: GID, playerId: P1, customToken: SECRETS.custom, rejoinUrl: `https://x.test/g/${GID}#k=${SECRETS.secret}`, version: 3, replay: false, sv: 1 });
const commanded = ok({ ok: true, version: 8, view: gameViews["player"], replay: false, sv: 1 });
const rejection = (reason: string): CallResult => ok({ ok: false, reason, version: 7, sv: 1 });

type Call = { name: string; data: Record<string, unknown>; appCheck: string | undefined; idToken: string | undefined };

type Harness = {
  deps: PlaytestDeps;
  out: string[];
  err: string[];
  files: Map<string, string>;
  calls: Call[];
  events: string[];
  deleted: string[];
};

function harness(over: Partial<PlaytestDeps> = {}, replies: Record<string, CallResult> = {}): Harness {
  const files = new Map<string, string>();
  const h: Harness = { deps: undefined as never, out: [], err: [], files, calls: [], events: [], deleted: [] };
  let n = 0;
  h.deps = {
    env: {},
    out: (line) => h.out.push(line),
    err: (line) => h.err.push(line),
    now: () => NOW,
    uuid: () => U((n += 1)),
    mintToken: () => SECRETS.debug,
    stateDir: "/state",
    pid: 4000,
    host: "test-host",
    alive: () => true,
    state: {
      read: async (path) => files.get(path) ?? null,
      write: async (path, text) => void files.set(path, text),
      create: async (path, text) => {
        if (files.has(path)) return false;
        files.set(path, text);
        return true;
      },
      remove: async (path) => void files.delete(path),
      removeIf: async (path, expected) => {
        if (files.get(path) !== expected) return false;
        files.delete(path);
        return true;
      },
      list: async (dir) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    },
    registerDebugToken: async (token, onRegistered) => {
      h.events.push(`register:${token}`);
      onRegistered?.({ debugToken: token, appId: DELETE_IDS.appId, resourceName: DELETE_IDS.resourceName, resourceId: DELETE_IDS.resourceId, projectNumber: DELETE_IDS.projectNumber });
      return async () => void h.events.push("release");
    },
    exchangeDebugToken: async (token) => {
      h.events.push(`exchange:${token}`);
      return SECRETS.appCheck;
    },
    listDebugTokens: async () => [],
    deleteDebugToken: async (name) => void h.deleted.push(name),
    call: async (name, data, appCheck, idToken) => {
      h.calls.push({ name, data: data as Record<string, unknown>, appCheck, idToken });
      const reply = replies[name];
      if (reply) return reply;
      if (name === "joinGame") return joined;
      if (name === "command") return commanded;
      if (name === "rejoin") return ok({ ok: true, playerId: P1, customToken: SECRETS.custom, sv: 1 });
      throw new Error(`unexpected callable ${name}`);
    },
    signInWithCustomToken: async () => ({ idToken: SECRETS.id, refreshToken: SECRETS.refresh }),
    refreshIdToken: async () => ({ idToken: SECRETS.id, refreshToken: SECRETS.refresh2 }),
    readViewDoc: async () => ({ status: 200, doc: viewDocs["playerNoDraftRegion"] }),
    readRoundDoc: async () => ({ status: 200, doc: roundDocs["plain"] }),
    ...over,
  };
  return h;
}

const run = async (argv: string[], over: Partial<PlaytestDeps> = {}, replies: Record<string, CallResult> = {}, seed?: Record<string, string>) => {
  const h = harness(over, replies);
  for (const [k, v] of Object.entries(seed ?? {})) h.files.set(k, v);
  const code = await main(argv, h.deps);
  return { code, h, text: [...h.out, ...h.err].join("\n") };
};

const SESSION = JSON.stringify({ v: 1, project: PROJECT, gameId: GID, playerId: P1, refreshToken: SECRETS.refresh, rejoinSecret: SECRETS.secret });
const withSession = { "/state/s1.json": SESSION };
const stateOf = (h: Harness, seat = "s1"): Record<string, unknown> => JSON.parse(h.files.get(`/state/${seat}.json`) ?? "null") as Record<string, unknown>;
const joinArgv = ["join", "--game", GID, "--name", "Bot", "--seat", "s1"];

/** A promise that settles within `ms` (green) or is reported as hung (red for a missing deadline). */
async function beforeDeadline<T>(promise: Promise<T>, ms = 1000): Promise<{ settled: true; value: T } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms);
  });
  const outcome = await Promise.race([promise.then((value) => ({ settled: true as const, value })), timeout]);
  if (timer !== undefined) clearTimeout(timer);
  return outcome;
}

// ---------------------------------------------------------------------------------------------------------------------
// P1: the project guard
// ---------------------------------------------------------------------------------------------------------------------

test("P1 the guard accepts staging and demo- projects, refuses the rest, and --allow-project names the exception", () => {
  expect(checkProject("deepcuts-staging")).toBeNull();
  expect(checkProject("demo-deepcuts")).toBeNull();
  expect(checkProject("deepcuts-prod")).toContain("--allow-project deepcuts-prod");
  expect(checkProject("deepcuts-prod", "deepcuts-prod")).toBeNull();
  expect(checkProject("deepcuts-prod", "other-project")).not.toBeNull();
  expect(checkProject("demox")).not.toBeNull();
});

test("P1 a refused project exits 2 before any effect, for every subcommand", async () => {
  const boom = (): never => {
    throw new Error("an effect ran before the guard");
  };
  const none: Partial<PlaytestDeps> = {
    registerDebugToken: boom, exchangeDebugToken: boom, call: boom, signInWithCustomToken: boom, refreshIdToken: boom, readViewDoc: boom, readRoundDoc: boom, listDebugTokens: boom, deleteDebugToken: boom,
    state: { read: boom, write: boom, create: boom, remove: boom, removeIf: boom, list: boom },
  };
  for (const argv of [["join", "--game", GID, "--name", "Bot"], ["view"], ["view", "--brief"], ["command", "leave"], ["rejoin"], ["leave"], ["leave", "--all"], ["round", "--n", "2"], ["cleanup"], ["cleanup", "--all"]]) {
    const { code, text } = await run([...argv, "--project", "deepcuts-prod"], none);
    expect(code).toBe(2);
    expect(text).toContain("deepcuts-prod");
  }
});

test("P1 --allow-project lets an otherwise refused project through; staging is the default project", async () => {
  const a = await run([...joinArgv, "--project", "deepcuts-prod", "--allow-project", "deepcuts-prod"]);
  expect(a.code).toBe(0);
  const b = await run(joinArgv);
  expect(b.code).toBe(0);
  expect(stateOf(b.h)["project"]).toBe(PROJECT);
});

test("P1 usage errors exit 2", async () => {
  for (const argv of [[], ["wat"], ["join", "--name", "Bot"], ["join", "--game", GID], ["command"], ["view", "--seat", "../x"], ["view", "--bogus", "1"]]) {
    expect((await run(argv)).code).toBe(2);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// P3: the state file
// ---------------------------------------------------------------------------------------------------------------------

test("P3 the real state writer makes a 0600 file in a 0700 directory, lists and removes it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-state-"));
  try {
    const io = fsStateIO();
    const path = join(dir, "sub", "s1.json");
    await io.write(path, '{"a":1}');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "sub"))).mode & 0o777).toBe(0o700);
    await io.write(path, '{"a":2}');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).toBe('{"a":2}');
    expect(await io.read(path)).toBe('{"a":2}');
    expect(await io.list(join(dir, "sub"))).toEqual(["s1.json"]);
    await io.remove(path);
    await io.remove(path);
    expect(await io.read(path)).toBeNull();
    expect(await io.list(join(dir, "nowhere"))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("P3 .playtest/ is gitignored", async () => {
  const lines = (await Bun.file(join(import.meta.dir, "..", ".gitignore")).text()).split("\n").map((l) => l.trim());
  expect(lines).toContain(".playtest/");
});

// ---------------------------------------------------------------------------------------------------------------------
// P4, P5: join, the App Check debug token
// ---------------------------------------------------------------------------------------------------------------------

test("P4 join registers, exchanges, calls joinGame, signs in, stores the session and deletes the token", async () => {
  const { code, h } = await run(joinArgv);
  expect(code).toBe(0);
  expect(h.events).toEqual([`register:${SECRETS.debug}`, `exchange:${SECRETS.debug}`, "release"]);
  const call = h.calls[0];
  expect(call?.name).toBe("joinGame");
  expect(call?.appCheck).toBe(SECRETS.appCheck);
  expect(call?.data).toEqual({ v: 1, target: { gameId: GID }, displayName: "Bot", idempotencyKey: U(1) });
  expect(stateOf(h)).toEqual({ v: 1, project: PROJECT, gameId: GID, playerId: P1, refreshToken: SECRETS.refresh, rejoinSecret: SECRETS.secret });
  expect(JSON.parse(h.out.join("\n"))).toMatchObject({ ok: true, seat: "s1", gameId: GID, playerId: P1, version: 3 });
});

test("P4 a room code target is upper-cased; a game id target is sent as gameId", async () => {
  const { h } = await run(["join", "--game", "bcdf", "--name", "Bot", "--seat", "s1"]);
  expect(h.calls[0]?.data["target"]).toEqual({ code: "BCDF" });
});

test("P4 the debug token is deleted when the exchange, the call, the sign-in or a rejection fails", async () => {
  const failures: Partial<PlaytestDeps>[] = [
    { exchangeDebugToken: async () => { throw new Error("exchange failed"); } },
    { call: async () => { throw new Error("network down"); } },
    { signInWithCustomToken: async () => { throw new Error("sign-in failed"); } },
  ];
  for (const over of failures) {
    const { code, h } = await run(joinArgv, over);
    expect(code).toBe(1);
    expect(h.events.at(-1)).toBe("release");
  }
  const rejected = await run(joinArgv, {}, { joinGame: rejection("ROOM_FULL") });
  expect(rejected.code).toBe(1);
  expect(rejected.h.events.at(-1)).toBe("release");
  expect(rejected.h.out.join("")).toContain("ROOM_FULL");
  expect(rejected.h.files.size).toBe(0);
});

test("P4 a sign-in that fails after a successful join leaves the session stored so rejoin can recover it", async () => {
  const { code, h } = await run(joinArgv, { signInWithCustomToken: async () => { throw new Error("sign-in failed"); } });
  expect(code).toBe(1);
  expect(stateOf(h)).toMatchObject({ gameId: GID, playerId: P1, rejoinSecret: SECRETS.secret });
  expect(stateOf(h)["refreshToken"]).toBeUndefined();
  expect(stateOf(h)["joinKey"]).toBeUndefined();
});

test("P4 a join whose outcome is unknown keeps its key, and the next join reuses it; a seat already joined is refused", async () => {
  const lost = await run(joinArgv, { call: async () => { throw new Error("socket closed"); } });
  expect(lost.code).toBe(1);
  expect(stateOf(lost.h)["joinKey"]).toBe(U(1));
  expect(lost.text).not.toContain(U(1));
  const again = await run(joinArgv, {}, {}, { "/state/s1.json": lost.h.files.get("/state/s1.json") as string });
  expect(again.code).toBe(0);
  expect(again.h.calls[0]?.data["idempotencyKey"]).toBe(U(1));
  expect(stateOf(again.h)["joinKey"]).toBeUndefined();

  const twice = await run(joinArgv, {}, {}, withSession);
  expect(twice.code).toBe(1);
  expect(twice.h.calls).toEqual([]);
  expect(twice.text).toContain("leave");
});

test("P4 a saved join key is reused only when both the game and the name match", async () => {
  const lost = await run(joinArgv, { call: async () => { throw new Error("socket closed"); } });
  const saved = { "/state/s1.json": lost.h.files.get("/state/s1.json") as string };
  const renamed = await run(["join", "--game", GID, "--name", "Other", "--seat", "s1"], { uuid: () => U(2) }, {}, saved);
  expect(renamed.h.calls[0]?.data["idempotencyKey"]).toBe(U(2));
});

test("P5 APPCHECK_DEBUG_TOKEN skips the register and the delete", async () => {
  const { code, h } = await run(joinArgv, { env: { APPCHECK_DEBUG_TOKEN: "sentinel-env-debug" } });
  expect(code).toBe(0);
  expect(h.events).toEqual(["exchange:sentinel-env-debug"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// P6: view
// ---------------------------------------------------------------------------------------------------------------------

test("P6 view refreshes the ID token, stores the rotated refresh token, reads its own doc and prints the view", async () => {
  let read: unknown[] = [];
  const { code, h } = await run(["view", "--seat", "s1"], { readViewDoc: async (...a) => ((read = a), { status: 200, doc: viewDocs["playerNoDraftRegion"] }) }, {}, withSession);
  expect(code).toBe(0);
  expect(read).toEqual([GID, P1, SECRETS.id, SECRETS.appCheck]);
  expect(stateOf(h)["refreshToken"]).toBe(SECRETS.refresh2);
  const printed = JSON.parse(h.out.join("\n")) as Record<string, unknown>;
  expect(printed).toMatchObject({ ok: true, version: 7, view: gameViews["player"] });
  expect(h.events).toEqual([`register:${SECRETS.debug}`, `exchange:${SECRETS.debug}`, "release"]);
});

test("P6 a view with a value this CLI does not know is printed with an update warning; a malformed one is an error", async () => {
  const future = { ...(viewDocs["playerNoDraftRegion"] as Record<string, unknown>), view: { ...(gameViews["player"] as Record<string, unknown>), phase: "NEW_PHASE" } };
  const a = await run(["view", "--seat", "s1"], { readViewDoc: async () => ({ status: 200, doc: future }) }, {}, withSession);
  expect(a.code).toBe(0);
  expect(a.h.out.join("")).toContain("NEW_PHASE");
  expect(a.h.err.join("")).toContain("update");

  const broken = await run(["view", "--seat", "s1"], { readViewDoc: async () => ({ status: 200, doc: { schema: 1 } }) }, {}, withSession);
  expect(broken.code).toBe(1);
  expect(broken.h.err.join("")).toContain("update");
  expect(broken.h.out).toEqual([]);
});

test("P6 a missing or refused view doc is an error naming the next step", async () => {
  const none = await run(["view", "--seat", "s1"], { readViewDoc: async () => ({ status: 404 }) }, {}, withSession);
  expect(none.code).toBe(1);
  expect(none.h.err.join("")).toContain("no view");
  const denied = await run(["view", "--seat", "s1"], { readViewDoc: async () => ({ status: 403 }) }, {}, withSession);
  expect(denied.code).toBe(1);
  expect(denied.h.err.join("")).toContain("rejoin");
});

// #132 C1: the seat CLI's `view` output carries players[].progress (saved and target counts per writer), as the projector writes it.
test("P6 view of a WRITING doc prints players[].progress for each writer, with no update warning", async () => {
  const doc = JSON.parse(await readFile(join(import.meta.dir, "../packages/contracts/fixtures/views/writing__player-writer.json"), "utf8")) as Record<string, unknown>;
  const { code, h } = await run(["view", "--seat", "s1"], { readViewDoc: async () => ({ status: 200, doc }) }, {}, withSession);
  expect(code).toBe(0);
  expect(h.err.join("")).not.toContain("update");
  const printed = JSON.parse(h.out.join("\n")) as { view: { players: { name: string; progress: unknown }[] } };
  expect(printed.view.players.map((p) => [p.name, p.progress])).toEqual([
    ["Name0", { saved: { red: 4, green: 1 }, target: { red: 10, green: 3 } }],
    ["Name1", null],
    ["Name2", { saved: { red: 0, green: 0 }, target: { red: 10, green: 3 } }],
    ["Name3", { saved: { red: 10, green: 2 }, target: { red: 10, green: 3 } }],
  ]);
});

test("P6 view without a session names join", async () => {
  const { code, text } = await run(["view", "--seat", "nobody"]);
  expect(code).toBe(1);
  expect(text).toContain("join");
});

test("P6 decodeFirestoreDoc turns REST typed values into plain JSON", () => {
  const doc = {
    name: "projects/p/databases/(default)/documents/games/g/views/v",
    fields: {
      s: { stringValue: "x" }, i: { integerValue: "42" }, d: { doubleValue: 1.5 }, b: { booleanValue: true }, n: { nullValue: null },
      a: { arrayValue: { values: [{ stringValue: "a" }, { integerValue: "1" }] } }, e: { arrayValue: {} },
      m: { mapValue: { fields: { k: { stringValue: "v" } } } }, em: { mapValue: {} }, t: { timestampValue: "2026-01-01T00:00:00Z" },
    },
  };
  expect(decodeFirestoreDoc(doc)).toEqual({ s: "x", i: 42, d: 1.5, b: true, n: null, a: ["a", 1], e: [], m: { k: "v" }, em: {}, t: "2026-01-01T00:00:00Z" });
});

// ---------------------------------------------------------------------------------------------------------------------
// P7: command
// ---------------------------------------------------------------------------------------------------------------------

const payloadFor = JSON.stringify({ red: ["a"], green: [] });

test("P7 command sends a strict-valid envelope with a fresh key and the seat's ID token, and prints the response", async () => {
  const { code, h } = await run(["command", "saveDraft", "--payload", payloadFor, "--seat", "s1"], {}, {}, withSession);
  expect(code).toBe(0);
  const call = h.calls[0] as Call;
  expect(call.name).toBe("command");
  expect(call.idToken).toBe(SECRETS.id);
  expect(call.appCheck).toBe(SECRETS.appCheck);
  expect(CommandEnvelopeSchema.safeParse(call.data).success).toBe(true);
  expect(call.data).toEqual({ v: 1, gameId: GID, idempotencyKey: U(1), type: "saveDraft", payload: { red: ["a"], green: [] } });
  expect(JSON.parse(h.out.join("\n"))).toMatchObject({ ok: true, version: 8, replay: false });
});

test("P7 the five expectedVersion types read a fresh view first; --expected-version overrides; others never send one", async () => {
  expect([...REQUIRES_EXPECTED].sort()).toEqual(["closeSubmissions", "confirmSubmission", "passJudging", "pickWinner", "writeIn"]);
  const order: string[] = [];
  const over: Partial<PlaytestDeps> = { readViewDoc: async () => (order.push("view"), { status: 200, doc: viewDocs["playerNoDraftRegion"] }) };
  const harnessed = harness(over);
  harnessed.files.set("/state/s1.json", SESSION);
  const inner = harnessed.deps.call;
  harnessed.deps.call = async (...a) => (order.push(`call:${a[0]}`), inner(...a));
  expect(await main(["command", "passJudging", "--seat", "s1"], harnessed.deps)).toBe(0);
  expect(order).toEqual(["view", "call:command"]);
  expect(harnessed.calls[0]?.data["expectedVersion"]).toBe(7);

  const explicit = await run(["command", "passJudging", "--expected-version", "3", "--seat", "s1"], over, {}, withSession);
  expect(explicit.h.calls[0]?.data["expectedVersion"]).toBe(3);

  const writeIn = await run(["command", "writeIn", "--payload", JSON.stringify({ text: "hi" }), "--seat", "s1"], {}, {}, withSession);
  expect(writeIn.h.calls[0]?.data["expectedVersion"]).toBe(7);

  const plain = await run(["command", "redraw", "--seat", "s1"], {}, {}, withSession);
  expect(plain.h.calls[0]?.data["expectedVersion"]).toBeUndefined();
});

test("P7 a STALE rejection is printed once and never resent", async () => {
  const { code, h } = await run(["command", "passJudging", "--seat", "s1"], {}, { command: rejection("STALE") }, withSession);
  expect(code).toBe(1);
  expect(h.calls.filter((c) => c.name === "command")).toHaveLength(1);
  expect(JSON.parse(h.out.join("\n"))).toMatchObject({ ok: false, reason: "STALE" });
});

test("P7 --key reuses the idempotency key; a transport failure is an error that does not resend", async () => {
  const { h } = await run(["command", "redraw", "--key", U(77), "--seat", "s1"], {}, {}, withSession);
  expect(h.calls[0]?.data["idempotencyKey"]).toBe(U(77));
  const lost = await run(["command", "redraw", "--seat", "s1"], { call: async () => { throw new Error("socket closed"); } }, {}, withSession);
  expect(lost.code).toBe(1);
  expect(lost.h.err.join("")).toContain("--key");
});

test("P7 the retry hint appears only when the response was lost, not on a definitive refusal", async () => {
  const refused = await run(["command", "redraw", "--seat", "s1"], { call: async () => ({ ok: false, status: 403, code: "permission-denied" }) }, {}, withSession);
  expect(refused.code).toBe(1);
  expect(refused.h.err.join("")).toContain("permission-denied");
  expect(refused.h.err.join("")).not.toContain("--key");
  const join = await run(joinArgv, { call: async () => ({ ok: false, status: 400, code: "invalid-argument" }) });
  expect(join.h.err.join("")).not.toContain("retry safely");
});

test("P7 a payload that is not JSON or does not fit the type is a usage error before any network call", async () => {
  for (const argv of [["command", "saveDraft", "--payload", "{nope"], ["command", "castVote", "--payload", "{}"], ["command", "notACommand"], ["command", "startGame", "--payload", '{"x":1}']]) {
    const { code, h } = await run([...argv, "--seat", "s1"], {}, {}, withSession);
    expect(code).toBe(2);
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// P8: a revoked seat, rejoin
// ---------------------------------------------------------------------------------------------------------------------

test("P8 a revoked or expired refresh token is a clear error naming rejoin, not a silent rejoin", async () => {
  const { code, h } = await run(["view", "--seat", "s1"], { refreshIdToken: async () => { throw new Error("TOKEN_EXPIRED"); } }, {}, withSession);
  expect(code).toBe(1);
  expect(h.err.join("")).toContain("rejoin");
  expect(h.calls.filter((c) => c.name === "rejoin")).toEqual([]);
});

test("P8 rejoin sends the stored secret, signs in again and stores the new refresh token", async () => {
  const { code, h } = await run(["rejoin", "--seat", "s1"], { signInWithCustomToken: async () => ({ idToken: SECRETS.id, refreshToken: "sentinel-refresh-new" }) }, {}, withSession);
  expect(code).toBe(0);
  expect(h.calls[0]).toMatchObject({ name: "rejoin", data: { v: 1, gameId: GID, secret: SECRETS.secret }, appCheck: SECRETS.appCheck });
  expect(stateOf(h)["refreshToken"]).toBe("sentinel-refresh-new");
  expect(stateOf(h)["rejoinSecret"]).toBe(SECRETS.secret);
  const refused = await run(["rejoin", "--seat", "s1"], {}, { rejoin: rejection("NOT_FOUND") }, withSession);
  expect(refused.code).toBe(1);
  expect(refused.h.out.join("")).toContain("NOT_FOUND");
});

// ---------------------------------------------------------------------------------------------------------------------
// P9: leave, cleanup
// ---------------------------------------------------------------------------------------------------------------------

test("P9 leave sends the leave command, removes the state, and a repeat is a no-op", async () => {
  const first = await run(["leave", "--seat", "s1"], {}, {}, withSession);
  expect(first.code).toBe(0);
  expect(first.h.calls[0]?.data).toMatchObject({ type: "leave", gameId: GID });
  expect(first.h.files.size).toBe(0);
  const again = await run(["leave", "--seat", "s1"]);
  expect(again.code).toBe(0);
  expect(again.h.calls).toEqual([]);
  expect(again.h.events).toEqual([]);
});

test("P9 leave treats an already-gone seat as left, but keeps the state on any other failure", async () => {
  const revoked = ok({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 7, sv: 1 });
  for (const reply of [rejection("NOT_FOUND"), revoked]) {
    const { code, h } = await run(["leave", "--seat", "s1"], {}, { command: reply }, withSession);
    expect(code).toBe(0);
    expect(h.files.size).toBe(0);
  }
  // A bare NOT_AUTHORIZED is a guard rejection for a live seat: the only copy of the rejoin secret stays.
  for (const reply of [rejection("NOT_AUTHORIZED"), rejection("RATE_LIMITED")]) {
    const kept = await run(["leave", "--seat", "s1"], {}, { command: reply }, withSession);
    expect(kept.code).toBe(1);
    expect(kept.h.files.size).toBe(1);
  }
  for (const message of ["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_DISABLED", "USER_NOT_FOUND"]) {
    const gone = await run(["leave", "--seat", "s1"], { refreshIdToken: async () => { throw new Error(`securetoken answered 400 ${message}`); } }, {}, withSession);
    expect(gone.code).toBe(0);
    expect(gone.h.files.size).toBe(0);
  }
});

test("P9 leave after the game is over (WRONG_PHASE) exits 0, removes the state and says so; command still reports WRONG_PHASE", async () => {
  const over = await run(["leave", "--seat", "s1"], {}, { command: rejection("WRONG_PHASE") }, withSession);
  expect(over.code).toBe(0);
  expect(over.h.files.size).toBe(0);
  expect(JSON.parse(over.h.out.join(""))).toEqual({ ok: true, seat: "s1", left: false, note: "game over" });
  const cmd = await run(["command", "redraw", "--seat", "s1"], {}, { command: rejection("WRONG_PHASE") }, withSession);
  expect(cmd.code).toBe(1);
  expect(cmd.h.files.size).toBe(1);
  expect(cmd.h.out.join("")).toContain("WRONG_PHASE");
});

test("P9 leave --all mixes a finished game, a live seat and a kept failure", async () => {
  const seed = { "/state/a.json": SESSION, "/state/b.json": SESSION, "/state/c.json": SESSION };
  const answers = [rejection("WRONG_PHASE"), commanded, rejection("RATE_LIMITED")];
  let i = 0;
  const { code, h } = await run(["leave", "--all", "--force"], { call: async () => answers[i++] as CallResult }, {}, seed);
  expect(code).toBe(1);
  expect([...h.files.keys()]).toEqual(["/state/c.json"]);
  expect(h.out.join("\n")).toContain('"note":"game over"');
});

test("P9 a transient refresh failure (network, 5xx, 429) keeps the state and never says the seat is gone", async () => {
  for (const message of ["fetch failed", "securetoken answered 503 UNAVAILABLE", "securetoken answered 429 TOO_MANY_ATTEMPTS_TRY_LATER"]) {
    const down: Partial<PlaytestDeps> = { refreshIdToken: async () => { throw new Error(message); } };
    const leave = await run(["leave", "--seat", "s1"], down, {}, withSession);
    expect(leave.code).toBe(1);
    expect(leave.h.files.size).toBe(1);
    expect(leave.h.out.join("")).not.toContain("already gone");
    for (const argv of [["view", "--seat", "s1"], ["command", "redraw", "--seat", "s1"]]) {
      const r = await run(argv, down, {}, withSession);
      expect(r.code).toBe(1);
      expect(r.h.err.join("")).not.toContain("rejoin");
      expect(r.h.files.size).toBe(1);
    }
  }
});

test("P9 leave --all carries on past an unreadable, foreign or unknown-version state file and exits 1", async () => {
  const seed = { "/state/a.json": "{not json", "/state/b.json": JSON.stringify({ v: 1, project: "other", gameId: GID, playerId: P1 }), "/state/c.json": JSON.stringify({ v: 9 }), "/state/d.json": SESSION };
  const { code, h } = await run(["leave", "--all", "--force"], {}, {}, seed);
  expect(code).toBe(1);
  expect(h.calls.filter((c) => c.name === "command")).toHaveLength(1);
  expect([...h.files.keys()].sort()).toEqual(["/state/a.json", "/state/b.json", "/state/c.json"]);
});

test("P9 leave --all leaves every stored seat", async () => {
  const seed = { "/state/a.json": SESSION, "/state/b.json": SESSION, "/state/notes.txt": "keep" };
  const { code, h } = await run(["leave", "--all", "--force"], {}, {}, seed);
  expect(code).toBe(0);
  expect(h.calls.filter((c) => c.name === "command")).toHaveLength(2);
  expect([...h.files.keys()]).toEqual(["/state/notes.txt"]);
});

test("P9 cleanup deletes orphaned playtest- tokens that are old enough, leaves others, and a repeat deletes nothing", async () => {
  const old = new Date(NOW - 60 * 60 * 1000).toISOString();
  const fresh = new Date(NOW - 60 * 1000).toISOString();
  let listing = [
    { name: "tokens/old", displayName: `playtest-${old}` },
    { name: "tokens/fresh", displayName: `playtest-${fresh}` },
    { name: "tokens/smoke", displayName: `smoke-${old}` },
    { name: "tokens/web", displayName: "someone-elses" },
  ];
  const over: Partial<PlaytestDeps> = {
    listDebugTokens: async () => listing,
    deleteDebugToken: async (name) => void (listing = listing.filter((t) => t.name !== name)),
  };
  const first = await run(["cleanup"], over);
  expect(first.code).toBe(0);
  expect(listing.map((t) => t.name)).toEqual(["tokens/fresh", "tokens/smoke", "tokens/web"]);
  const second = await run(["cleanup"], over);
  expect(second.code).toBe(0);
  expect(listing).toHaveLength(3);
});

test("P9 cleanup --all and --seat remove stored sessions without leaving, and never touch the network for an absent seat", async () => {
  const seed = { "/state/a.json": SESSION, "/state/b.json": SESSION };
  const one = await run(["cleanup", "--seat", "a"], {}, {}, seed);
  expect([...one.h.files.keys()]).toEqual(["/state/b.json"]);
  expect(one.h.calls).toEqual([]);
  const all = await run(["cleanup", "--all", "--force"], {}, {}, seed);
  expect(all.h.files.size).toBe(0);
  const absent = await run(["cleanup", "--seat", "zzz"]);
  expect(absent.code).toBe(0);
});

// ---------------------------------------------------------------------------------------------------------------------
// P2: no secret reaches stdout, stderr or an error
// ---------------------------------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------------------------------
// P10 (issue #117): round, a rules-gated read of one resolved round
// ---------------------------------------------------------------------------------------------------------------------

const resolvedView = { ...(viewDocs["playerNoDraftRegion"] as Record<string, unknown>), view: { ...(gameViews["player"] as Record<string, unknown>), resolved: 2 } };
const printed = (h: Harness): Record<string, unknown> => JSON.parse(h.out.join("")) as Record<string, unknown>;

test("P10 round --n 2 reads rounds/2 and the seat's view once for play names, printing playerId and name on every play", async () => {
  const reads: unknown[][] = [];
  let viewReads = 0;
  const { code, h } = await run(["round", "--n", "2", "--seat", "s1"], {
    readViewDoc: async () => (viewReads += 1, { status: 200, doc: viewDocs["playerNoDraftRegion"] }),
    readRoundDoc: async (...a) => { reads.push(a); return { status: 200, doc: roundDocs["plain"] }; },
  }, {}, withSession);
  expect(code).toBe(0);
  expect(viewReads).toBe(1);
  expect(reads).toEqual([[GID, 2, SECRETS.id, SECRETS.appCheck]]);
  expect(printed(h)).toMatchObject({
    ok: true, round: 2, judgeId: expect.any(String), winner: { playerId: expect.any(String), cardId: expect.any(String), text: "first", pitch: null },
    green: { text: "the green card" }, absent: expect.any(Array), redacted: false, resolvedAt: 1700000000000,
  });
  expect(printed(h)["plays"]).toEqual([
    { playerId: P1, name: "Ada", cardId: "c_0000000001", text: "first", pitch: null },
    { playerId: P3, name: "Cy", cardId: "c_0000000002", text: "second", pitch: "because" },
  ]);
});

test("P10 --n defaults to the last resolved round of the seat's view, reusing that one view read for play names; resolved 0 and a departed view are clear errors", async () => {
  const reads: unknown[][] = [];
  let viewReads = 0;
  const read: Partial<PlaytestDeps> = { readViewDoc: async () => (viewReads += 1, { status: 200, doc: resolvedView }), readRoundDoc: async (...a) => { reads.push(a); return { status: 200, doc: roundDocs["plain"] }; } };
  const def = await run(["round", "--seat", "s1"], read, {}, withSession);
  expect(def.code).toBe(0);
  expect(viewReads).toBe(1);
  expect(reads[0]?.[1]).toBe(2);
  expect((printed(def.h)["plays"] as Record<string, unknown>[]).map((p) => p["name"])).toEqual(["Ada", "Cy"]);
  const none = await run(["round", "--seat", "s1"], {}, {}, withSession);
  expect(none.code).toBe(1);
  expect(none.h.err.join("")).toContain("no round has resolved yet");
  const gone = await run(["round", "--seat", "s1"], { readViewDoc: async () => ({ status: 200, doc: viewDocs["departed"] }) }, {}, withSession);
  expect(gone.code).toBe(1);
  expect(gone.h.err.join("")).toContain("--n");
});

test("P10 a redacted round with null texts prints; an unknown enum warns and prints; a broken shape says to git pull", async () => {
  const redacted = await run(["round", "--n", "10", "--seat", "s1"], { readRoundDoc: async () => ({ status: 200, doc: roundDocs["redacted"] }) }, {}, withSession);
  expect(redacted.code).toBe(0);
  expect(printed(redacted.h)).toMatchObject({ redacted: true, green: { text: null }, winner: { text: null } });
  const extra = await run(["round", "--n", "2", "--seat", "s1"], { readRoundDoc: async () => ({ status: 200, doc: { ...(roundDocs["plain"] as object), schema: 1, newField: "x" } }) }, {}, withSession);
  expect(extra.code).toBe(0);
  expect(extra.h.err.join("")).toContain("git pull");
  const broken = await run(["round", "--n", "2", "--seat", "s1"], { readRoundDoc: async () => ({ status: 200, doc: { round: "two" } }) }, {}, withSession);
  expect(broken.code).toBe(1);
  expect(broken.h.err.join("")).toContain("git pull");
});

test("P10 round never prints a secret, even one embedded in the round's text", async () => {
  const doc = { ...(roundDocs["plain"] as Record<string, unknown>), green: { id: "c_0000000900", text: `leak ${SECRETS.refresh}` } };
  const { text, h } = await run(["round", "--n", "2", "--seat", "s1"], { readRoundDoc: async () => ({ status: 200, doc }) }, {}, withSession);
  for (const secret of ALL) expect(text).not.toContain(secret);
  expect(h.out.join("")).toContain("<redacted>");
});

test("P10 round maps 404 to a not-resolved failure, 401 and 403 to a rejoin hint, and any other status to its number", async () => {
  const at = (status: number) => run(["round", "--n", "2", "--seat", "s1"], { readRoundDoc: async () => ({ status }) }, {}, withSession);
  const missing = await at(404);
  expect(missing.code).toBe(1);
  expect(missing.h.err.join("")).toContain("round 2 of this game has not resolved");
  for (const status of [401, 403]) {
    const r = await at(status);
    expect(r.code).toBe(1);
    expect(r.h.err.join("")).toContain("rejoin --seat s1");
    expect(r.h.files.size).toBe(1);
  }
  const other = await at(503);
  expect(other.code).toBe(1);
  expect(other.h.err.join("")).toContain("503");
});

test("P10 --n must be a whole number of 1 or more and belongs to round only; round with no session says so", async () => {
  for (const argv of [["round", "--n", "0"], ["round", "--n", "x"], ["round", "--n", "1.5"], ["view", "--n", "2"], ["command", "redraw", "--n", "2"], ["leave", "--n", "2"]]) {
    const { code, h } = await run([...argv, "--seat", "s1"], {}, {}, withSession);
    expect(`${argv.join(" ")}: ${code}`).toBe(`${argv.join(" ")}: 2`);
    expect(h.calls).toEqual([]);
  }
  const none = await run(["round", "--n", "2", "--seat", "s1"]);
  expect(none.code).toBe(1);
  expect(none.h.err.join("")).toContain("no session for seat s1");
});

test("P13 round --n still prints plays with playerId and name null plus a warning when its view read fails", async () => {
  for (const over of [
    { readViewDoc: async () => { throw new Error("view unavailable"); } },
    { readViewDoc: async () => ({ status: 503 }) },
  ] as Partial<PlaytestDeps>[]) {
    const { code, h } = await run(["round", "--n", "2", "--seat", "s1"], { ...over, readRoundDoc: async () => ({ status: 200, doc: roundDocs["plain"] }) }, {}, withSession);
    expect(code).toBe(0);
    expect(h.err.join("\n")).toContain("play names");
    const plays = printed(h)["plays"] as Record<string, unknown>[];
    expect(plays.map((p) => [p["playerId"], p["name"]])).toEqual([[P1, null], [P3, null]]);
    expect(h.out.join("")).not.toContain('"name":"Ada"');
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// P12 (issue #131): view --brief, plain text lines and the seen-rounds cursor
// ---------------------------------------------------------------------------------------------------------------------

const viewAt = (resolved: number, view: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...(viewDocs["playerNoDraftRegion"] as Record<string, unknown>), view: { ...(gameViews["player"] as Record<string, unknown>), resolved, ...view },
});
const withCursor = (seenResolved: number): Record<string, string> => ({ "/state/s1.json": JSON.stringify({ ...(JSON.parse(SESSION) as object), seenResolved }) });
/** Round reads recorded by number; each answers the plain fixture renumbered, or what `answer` says for that round. */
const roundReader = (reads: number[], answer: (n: number) => { status: number; doc?: unknown } | undefined = () => undefined): Partial<PlaytestDeps> => ({
  readRoundDoc: async (_g, n) => (reads.push(n), answer(n) ?? { status: 200, doc: { ...(roundDocs["plain"] as object), round: n } }),
});
const briefArgv = ["view", "--brief", "--seat", "s1"];
/** The player view at another phase (or with other fields) for the #148 game-over cases. */
const atPhase = (phase: string, resolved: number, over: Record<string, unknown> = {}): Record<string, unknown> => viewAt(resolved, { phase, ...over });

test("P12a view --brief prints text lines, not JSON; plain view is byte-for-byte unchanged and writes no cursor", async () => {
  const b = await run(briefArgv, {}, {}, withSession);
  expect(b.code).toBe(0);
  const text = b.h.out.join("\n");
  expect(() => JSON.parse(text)).toThrow();
  expect(text.split("\n")[0]).toBe("Round 2 · PLAYING · family · pitch on · room BCDF · 0 resolved · v7");
  expect(text).toContain("Your turn: play a card from your hand");
  expect(text).toContain("Scores: Ada 0 · Bo 2 · Cy 1 (left) · first to 5");
  expect(text).toContain("Cy left; their card was withdrawn");

  const plain = await run(["view", "--seat", "s1"], {}, {}, withSession);
  // The loose parse fixes the key order, as it did before #131; the one-off comparison against the step base is in the ledger.
  expect(plain.h.out).toEqual([JSON.stringify({ ok: true, version: 7, view: ViewDocLooseSchema.parse(viewDocs["playerNoDraftRegion"]).view })]);
  expect(stateOf(plain.h)["seenResolved"]).toBeUndefined();
  expect(stateOf(plain.h)["waitSeen"]).toBeUndefined();
});

test("P12b with no cursor the brief shows only the last resolved round and saves the cursor", async () => {
  const reads: number[] = [];
  const { code, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(2) }), ...roundReader(reads) }, {}, withSession);
  expect(code).toBe(0);
  expect(reads).toEqual([2]);
  const text = h.out.join("\n");
  expect(text).toContain("Last round:");
  expect(text).toContain('  Round 2: Bo judged "the green card"; you won with "first"');
  expect(stateOf(h)["seenResolved"]).toBe(2);

  const none = await run(briefArgv, roundReader(reads), {}, withSession);
  expect(reads).toEqual([2]);
  expect(none.h.out.join("\n")).not.toContain("Last round:");
  expect(stateOf(none.h)["seenResolved"]).toBe(0);
});

test("P12b cursor k with resolved k+2 reads k+1 and k+2; more than 3 new rounds are capped with a pointer; nothing new reads nothing", async () => {
  const reads: number[] = [];
  const two = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(reads) }, {}, withCursor(1));
  expect(reads).toEqual([2, 3]);
  expect(two.h.out.join("\n")).toContain("Since your last look:");
  expect(stateOf(two.h)["seenResolved"]).toBe(3);

  const capped: number[] = [];
  const many = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(6) }), ...roundReader(capped) }, {}, withCursor(1));
  expect(capped).toEqual([4, 5, 6]);
  expect(many.h.out.join("\n")).toContain("  Rounds 2–3 also resolved; run round --n <N> --seat s1");
  expect(stateOf(many.h)["seenResolved"]).toBe(6);

  const idle: number[] = [];
  const same = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(idle) }, {}, withCursor(3));
  expect(idle).toEqual([]);
  expect(same.h.out.join("\n")).not.toContain("Since your last look:");
  expect(stateOf(same.h)["seenResolved"]).toBe(3);
});

test("P12b a cursor ahead of resolved reads nothing, prints no rounds and is saved back down to resolved", async () => {
  const reads: number[] = [];
  const { code, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(reads) }, {}, withCursor(5));
  expect(code).toBe(0);
  expect(reads).toEqual([]);
  expect(h.out.join("\n")).not.toMatch(/Since your last look:|Last round:|also resolved/);
  expect(stateOf(h)["seenResolved"]).toBe(3);
});

test("P12b a failed read on the first look saves resolved - 1, so the next look reports that round as new", async () => {
  const reads: number[] = [];
  const first = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(reads, (n) => (n === 3 ? { status: 503 } : undefined)) }, {}, withSession);
  expect(first.code).toBe(0);
  expect(reads).toEqual([3]);
  expect(first.h.err.join("\n")).toContain("round 3");
  expect(first.h.out.join("\n")).not.toMatch(/Last round:|Since your last look:/);
  expect(stateOf(first.h)["seenResolved"]).toBe(2);

  const next = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(reads) }, {}, { "/state/s1.json": first.h.files.get("/state/s1.json") as string });
  expect(reads).toEqual([3, 3]);
  expect(next.h.out.join("\n")).toContain("Since your last look:\n  Round 3:");
  expect(stateOf(next.h)["seenResolved"]).toBe(3);
});

test("P12b the cursor is saved only after the brief is printed", async () => {
  const order: string[] = [];
  const h = harness({ readViewDoc: async () => ({ status: 200, doc: viewAt(2) }) });
  h.files.set("/state/s1.json", SESSION);
  const { out, state } = h.deps;
  h.deps.out = (line) => (order.push("out"), out(line));
  h.deps.state = { ...state, write: async (path, text) => (order.push(text.includes("seenResolved") ? "cursor" : "write"), state.write(path, text)) };
  expect(await main(briefArgv, h.deps)).toBe(0);
  expect(order.filter((e) => e !== "write")).toEqual(["out", "cursor"]);
});

test("P12b a failed round read warns, keeps the cursor before that round, prints the rest and exits 0", async () => {
  for (const fail of [() => ({ status: 503 }), () => { throw new Error("socket closed"); }, () => ({ status: 200, doc: { round: "x" } })]) {
    const reads: number[] = [];
    const { code, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(3) }), ...roundReader(reads, (n) => (n === 2 ? fail() : undefined)) }, {}, withCursor(0));
    expect(code).toBe(0);
    expect(h.err.join("\n")).toMatch(/^playtest: .*round 2/m);
    expect(h.err.join("\n")).toContain("round --n 2 --seat s1");
    expect(h.out.join("\n")).toContain("  Round 1:");
    expect(h.out.join("\n")).not.toContain("  Round 3:");
    expect(stateOf(h)["seenResolved"]).toBe(1);
  }
});

test("P12b a redacted round prints (text withdrawn)", async () => {
  const { h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(10) }), ...roundReader([], () => ({ status: 200, doc: roundDocs["redacted"] })) }, {}, withSession);
  expect(h.out.join("\n")).toContain("  Round 10: Bo judged; you won (text withdrawn)");
});

test("P12c the cursor save keeps the rotated refresh token", async () => {
  const { h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(2) }) }, {}, withSession);
  expect(stateOf(h)).toMatchObject({ refreshToken: SECRETS.refresh2, seenResolved: 2, rejoinSecret: SECRETS.secret });
});

test("P12d --brief on any other subcommand is a usage error, exit 2, before any effect", async () => {
  for (const argv of [["round", "--brief"], ["command", "redraw", "--brief"], [...joinArgv, "--brief"], ["rejoin", "--brief"], ["leave", "--brief"], ["cleanup", "--brief"]]) {
    const { code, h } = await run([...argv, "--seat", "s1"], {}, {}, withSession);
    expect(`${argv.join(" ")}: ${code}`).toBe(`${argv.join(" ")}: 2`);
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.err.join("")).toContain("--brief applies to view only");
  }
});

test("P2 view --brief redacts a secret embedded in the hand, the reveal or a round's text", async () => {
  const p = gameViews["player"] as { you: Record<string, unknown> };
  const doc = viewAt(2, {
    round: { number: 2, judgeId: P1, phase: "JUDGING", green: { id: "c_0000000900", text: "g" }, expected: [], submittedBy: [], reveal: [{ submissionId: "c_0000000001", text: `leak ${SECRETS.refresh2}`, pitch: null }] },
    you: { ...p.you, hand: [{ id: "c_0000000010", text: `leak ${SECRETS.refresh}` }] },
  });
  const round = { ...(roundDocs["plain"] as Record<string, unknown>), plays: [{ playerId: P1, cardId: "c_0000000001", text: `leak ${SECRETS.secret}`, pitch: null }] };
  const { code, text, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc }), readRoundDoc: async () => ({ status: 200, doc: round }) }, {}, withSession);
  expect(code).toBe(0);
  for (const secret of ALL) expect(text).not.toContain(secret);
  expect(h.out.join("\n").match(/<redacted>/g)?.length).toBe(3);
});

// ---------------------------------------------------------------------------------------------------------------------
// P12e (#148): the game-over block also reads the last resolved round, once, without moving the cursor
// ---------------------------------------------------------------------------------------------------------------------

test("P12e at FINISHED with the cursor at resolved the last round is read once, printed as Final round, and the cursor stays put", async () => {
  const reads: number[] = [];
  const read: Partial<PlaytestDeps> = { readViewDoc: async () => ({ status: 200, doc: atPhase("FINISHED", 2, { winnerId: P1 }) }), ...roundReader(reads) };
  const first = await run(briefArgv, read, {}, withCursor(2));
  expect(first.code).toBe(0);
  expect(reads).toEqual([2]);
  const text = first.h.out.join("\n");
  expect(text.match(/Final round:/g)).toHaveLength(1);
  expect(text).toContain("Final round: Round 2:");
  expect(text).toContain("Scores: Bo 2 · Cy 1 (left) · Ada 0 · first to 5");
  expect(text).toContain("Winner: Ada");
  expect(text).not.toContain("The host ended this game");
  expect(stateOf(first.h)["seenResolved"]).toBe(2);

  // A second identical look prints the same bytes and writes nothing: the refresh token is not rotated again.
  const h = harness(read);
  h.files.set("/state/s1.json", first.h.files.get("/state/s1.json") as string);
  let writes = 0;
  const state = h.deps.state;
  h.deps.state = { ...state, write: async (path, value) => (writes += 1, state.write(path, value)) };
  expect(await main(briefArgv, h.deps)).toBe(0);
  expect(writes).toBe(0);
  expect(h.out.join("\n")).toBe(text);
  expect(reads).toEqual([2, 2]);
});

test("P12e with the cursor behind, the new-rounds loop already covers the final round: no extra read, no duplicate line", async () => {
  const reads: number[] = [];
  const { code, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: atPhase("ENDED", 3) }), ...roundReader(reads) }, {}, withCursor(1));
  expect(code).toBe(0);
  expect(reads).toEqual([2, 3]);
  const text = h.out.join("\n");
  expect(text.match(/Final round:/g)).toHaveLength(1);
  expect(text).toContain("Final round: Round 3:");
  expect(text.match(/Round 3:/g)).toHaveLength(1);
  expect(text).toContain("  Round 2:");
  expect(text).toContain("The host ended this game");
  expect(text).toContain("Scores: Bo 2 · Cy 1 (left) · Ada 0 · first to 5");
  expect(stateOf(h)["seenResolved"]).toBe(3);
});

test("P12e a failed final read warns, still prints the standings and exits 0 with the cursor unchanged", async () => {
  for (const fail of [() => ({ status: 503 }), () => { throw new Error("socket closed"); }, () => ({ status: 200, doc: { round: "x" } })]) {
    const reads: number[] = [];
    const r = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: atPhase("FINISHED", 2) }), ...roundReader(reads, (n) => (n === 2 ? fail() : undefined)) }, {}, withCursor(2));
    expect(r.code).toBe(0);
    expect(reads).toEqual([2]);
    expect(r.h.err.join("\n")).toMatch(/^playtest: .*round 2/m);
    expect(r.h.err.join("\n")).toContain("round --n 2 --seat s1");
    expect(r.h.out.join("\n")).toContain("Scores: Bo 2 · Cy 1 (left) · Ada 0 · first to 5");
    expect(r.h.out.join("\n")).not.toContain("Final round:");
    expect(stateOf(r.h)["seenResolved"]).toBe(2);
  }
});

test("P2 view --brief redacts a secret in the final round's green text, play text and pitch", async () => {
  const doc = atPhase("FINISHED", 2);
  const round = {
    ...(roundDocs["plain"] as Record<string, unknown>), round: 2,
    green: { id: "c_0000000900", text: `leak ${SECRETS.refresh}` },
    plays: [{ playerId: P1, cardId: "c_0000000001", text: `leak ${SECRETS.secret}`, pitch: `leak ${SECRETS.refresh2}` }],
  };
  const { code, text, h } = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc }), readRoundDoc: async () => ({ status: 200, doc: round }) }, {}, withCursor(2));
  expect(code).toBe(0);
  for (const secret of ALL) expect(text).not.toContain(secret);
  expect(h.out.join("\n")).toContain("Final round:");
  expect(h.out.join("\n").match(/<redacted>/g)?.length).toBe(3);
});

// ---------------------------------------------------------------------------------------------------------------------
// P14, P15 (#174): local wait sighting in the v1 state file and redaction of the new output
// ---------------------------------------------------------------------------------------------------------------------

const waitView = (over: Record<string, unknown> = {}): Record<string, unknown> => {
  const base = gameViews["player"] as { you: Record<string, unknown> };
  return viewAt(0, { version: 7, you: { ...base.you, turn: "submitted", status: "active" }, ...over });
};

test("P14 view --brief saves the wait sighting in v1 state, shows floor minutes from the first sighting, resets on version or turn change, and clears off a wait turn", async () => {
  const read = { readViewDoc: async () => ({ status: 200, doc: waitView() }) };
  const first = await run(briefArgv, read, {}, withSession);
  expect(first.code).toBe(0);
  expect(first.h.out.join("\n")).not.toContain("waiting at least");
  const firstState = stateOf(first.h);
  expect(firstState["v"]).toBe(1);
  expect(firstState["waitSeen"]).toEqual({ version: 7, turn: "submitted", at: NOW });
  expect(Object.keys(firstState["waitSeen"] as object).sort()).toEqual(["at", "turn", "version"]);
  const saved = { "/state/s1.json": first.h.files.get("/state/s1.json") as string };

  const later = NOW + (12 * 60 + 37) * 1000;
  const second = await run(briefArgv, { ...read, now: () => later }, {}, saved);
  expect(second.code).toBe(0);
  const secondText = second.h.out.join("\n");
  expect(secondText).toMatch(/Your turn: nothing; waiting for plays.*\(waiting at least 12m\)$/m);
  expect(stateOf(second.h)["waitSeen"]).toEqual({ version: 7, turn: "submitted", at: NOW });
  const afterSecond = { "/state/s1.json": second.h.files.get("/state/s1.json") as string };

  // A repeat look at the same clock prints the same bytes and writes nothing: the sighting is idempotent.
  const h = harness({ ...read, now: () => later });
  h.files.set("/state/s1.json", afterSecond["/state/s1.json"]);
  let writes = 0;
  const state = h.deps.state;
  h.deps.state = { ...state, write: async (path, value) => (writes += 1, state.write(path, value)) };
  expect(await main(briefArgv, h.deps)).toBe(0);
  expect(writes).toBe(0);
  expect(h.out.join("\n")).toBe(secondText);

  // A version bump resets the sighting: no suffix, and the new sighting starts now.
  const bumped = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: waitView({ version: 8 }) }), now: () => later }, {}, afterSecond);
  expect(bumped.h.out.join("\n")).not.toContain("waiting at least");
  expect(stateOf(bumped.h)["waitSeen"]).toEqual({ version: 8, turn: "submitted", at: later });
  const afterBump = { "/state/s1.json": bumped.h.files.get("/state/s1.json") as string };
  // A turn change resets it too.
  const base = gameViews["player"] as { you: Record<string, unknown> };
  const changedTurn = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: waitView({ version: 8, you: { ...base.you, turn: "judge_wait", status: "active" } }) }), now: () => later + 5 * 60_000 }, {}, afterBump);
  expect(changedTurn.code).toBe(0);
  expect(changedTurn.h.out.join("\n")).not.toContain("waiting at least");
  expect(stateOf(changedTurn.h)["waitSeen"]).toEqual({ version: 8, turn: "judge_wait", at: later + 5 * 60_000 });

  // A non-wait look clears the stored sighting; plain view never writes it even on a wait turn.
  const cleared = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewAt(0) }) }, {}, afterBump);
  expect(cleared.code).toBe(0);
  expect(stateOf(cleared.h)["waitSeen"]).toBeUndefined();
  expect(stateOf(cleared.h)["v"]).toBe(1);
  // A departed look also clears a stored sighting (the early return must not leave stale waitSeen).
  const departed = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: viewDocs["departed"] }) }, {}, afterBump);
  expect(departed.code).toBe(0);
  expect(departed.h.out.join("\n")).toBe("The host removed you");
  expect(stateOf(departed.h)["waitSeen"]).toBeUndefined();
  expect(stateOf(departed.h)["v"]).toBe(1);
  expect(stateOf(departed.h)["refreshToken"]).toBe(SECRETS.refresh2);
  const plain = await run(["view", "--seat", "s1"], read, {}, withSession);
  expect(plain.code).toBe(0);
  expect(stateOf(plain.h)["waitSeen"]).toBeUndefined();
  expect(stateOf(plain.h)["seenResolved"]).toBeUndefined();
  // leave and cleanup still remove a state file carrying a sighting.
  for (const argv of [["leave", "--seat", "s1"], ["cleanup", "--seat", "s1"]]) {
    const r = await run(argv, {}, {}, afterBump);
    expect(r.code).toBe(0);
    expect(r.h.files.size).toBe(0);
  }
});

test("P15 new brief and round text passes through redaction; the wait sighting stores only version, turn and at", async () => {
  const base = gameViews["player"] as { you: Record<string, unknown>; players: Record<string, unknown>[] };
  const leak = `leak ${SECRETS.refresh2}`;
  const players = base.players.map((p) => (p["id"] === P1 ? { ...p, name: leak } : p));
  const briefDoc = waitView({ players, you: { ...base.you, turn: "judge_wait", status: "active" } });
  const b = await run(briefArgv, { readViewDoc: async () => ({ status: 200, doc: briefDoc }) }, {}, withSession);
  expect(b.code).toBe(0);
  for (const secret of ALL) expect(b.text).not.toContain(secret);
  expect(b.h.out.join("\n")).toContain("<redacted>");
  const sighting = stateOf(b.h)["waitSeen"] as Record<string, unknown>;
  expect(Object.keys(sighting).sort()).toEqual(["at", "turn", "version"]);
  for (const secret of ALL) expect(JSON.stringify(sighting)).not.toContain(secret);
  expect(stateOf(b.h)["v"]).toBe(1);

  const round = { ...(roundDocs["plain"] as Record<string, unknown>), plays: [{ playerId: P1, cardId: "c_0000000001", text: "ok", pitch: null }, { playerId: P3, cardId: "c_0000000002", text: "second", pitch: null }] };
  const r = await run(["round", "--n", "2", "--seat", "s1"], { readViewDoc: async () => ({ status: 200, doc: viewAt(0, { players }) }), readRoundDoc: async () => ({ status: 200, doc: round }) }, {}, withSession);
  expect(r.code).toBe(0);
  for (const secret of ALL) expect(r.text).not.toContain(secret);
  expect(r.h.out.join("")).toContain("<redacted>");
  const plays = printed(r.h)["plays"] as Record<string, unknown>[];
  expect(plays[0]?.["name"]).toBe("leak <redacted>");
});

// A failing effect throws what a real one does: a message echoing what it was sent. Anything the CLI sent, it must redact.
const echoing = (...args: unknown[]): never => {
  throw new Error(`boom ${JSON.stringify(args)}`);
};
const subcommands: { argv: string[]; seed?: Record<string, string>; over?: Partial<PlaytestDeps> }[] = [
  { argv: joinArgv },
  { argv: ["view", "--seat", "s1"], seed: withSession },
  { argv: ["view", "--brief", "--seat", "s1"], seed: withSession, over: { readViewDoc: async () => ({ status: 200, doc: resolvedView }) } },
  { argv: ["command", "redraw", "--seat", "s1"], seed: withSession },
  { argv: ["command", "passJudging", "--seat", "s1"], seed: withSession },
  { argv: ["rejoin", "--seat", "s1"], seed: withSession },
  { argv: ["round", "--n", "2", "--seat", "s1"], seed: withSession },
  { argv: ["round", "--seat", "s1"], seed: withSession },
  { argv: ["leave", "--seat", "s1"], seed: withSession },
  { argv: ["leave", "--all", "--force"], seed: withSession },
  { argv: ["cleanup"] },
  { argv: ["cleanup", "--all", "--force"], seed: withSession },
];
const failures: [string, Partial<PlaytestDeps>][] = [
  ["nothing", {}],
  ["registerDebugToken", { registerDebugToken: echoing }],
  ["exchangeDebugToken", { exchangeDebugToken: echoing }],
  ["call", { call: echoing }],
  ["signInWithCustomToken", { signInWithCustomToken: echoing }],
  ["refreshIdToken", { refreshIdToken: echoing }],
  ["readViewDoc", { readViewDoc: echoing }],
  ["readRoundDoc", { readRoundDoc: echoing }],
  ["listDebugTokens", { listDebugTokens: echoing }],
  ["release", { registerDebugToken: async (token) => async () => echoing(token) }],
];

test("P2 no sentinel secret reaches stdout or stderr for any subcommand, with every effect failing in turn", async () => {
  for (const { argv, seed, over: base } of subcommands) {
    for (const [label, over] of failures) {
      const { text } = await run(argv, { mintToken: () => SECRETS.debug, ...(argv[0] === "join" ? { uuid: () => SECRETS.joinKey } : {}), ...base, ...over }, {}, seed);
      for (const secret of ALL) expect(`${argv.join(" ")} / ${label}: ${text.includes(secret) ? secret : "clean"}`).toBe(`${argv.join(" ")} / ${label}: clean`);
    }
  }
});

test("P2 a server rejection that echoes a secret is redacted, and a successful run prints none", async () => {
  const echo = ok({ ok: false, reason: "INVALID_ARGUMENT", detail: `see ${SECRETS.id} ${SECRETS.appCheck} ${SECRETS.refresh} ${SECRETS.secret}`, version: 1, sv: 1 });
  const { text } = await run(["command", "redraw", "--seat", "s1"], {}, { command: echo }, withSession);
  for (const secret of ALL) expect(text).not.toContain(secret);
  expect(text).toContain("<redacted>");
  for (const { argv, seed, over } of subcommands) {
    const { text: okText } = await run(argv, { ...(argv[0] === "join" ? { uuid: () => SECRETS.joinKey } : {}), ...over }, {}, seed);
    for (const secret of ALL) expect(okText).not.toContain(secret);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// A1 to A3 (#188): delete redaction, bounded token calls and pre-send wording
// ---------------------------------------------------------------------------------------------------------------------

test("A1 a failed delete echoing every identifier leaks none of them, prints one redacted warning, keeps the result JSON and exits 0", async () => {
  const args = ["command", "redraw", "--seat", "s1"];
  const baseline = await run(args, {}, {}, withSession);
  expect(baseline.code).toBe(0);
  const leak = `DELETE /v1/${DELETE_IDS.resourceName} answered 404 NOT_FOUND Debug token ${SECRETS.debug} resource ${DELETE_IDS.resourceId} for app ${DELETE_IDS.appId} in project ${DELETE_IDS.projectNumber} not found`;
  const over: Partial<PlaytestDeps> = {
    registerDebugToken: async (token, onRegistered) => {
      onRegistered?.({ debugToken: token, appId: DELETE_IDS.appId, resourceName: DELETE_IDS.resourceName, resourceId: DELETE_IDS.resourceId, projectNumber: DELETE_IDS.projectNumber });
      return async () => {
        throw new Error(leak);
      };
    },
  };
  const { code, h, text } = await run(args, over, {}, withSession);
  expect(code).toBe(0);
  expect(h.out).toEqual(baseline.h.out);
  expect(h.out).toHaveLength(1);
  for (const sentinel of [SECRETS.debug, DELETE_IDS.resourceName, DELETE_IDS.resourceId, DELETE_IDS.appId, DELETE_IDS.appSuffix, DELETE_IDS.projectNumber]) {
    expect(text).not.toContain(sentinel);
  }
  const warnings = h.err.filter((line) => line.startsWith("playtest:"));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("<redacted>");
  expect(warnings[0]).toContain("run cleanup to sweep it");
});

test("A2 a never-resolving register settles at the short deadline, exits 1 and sends no callable", async () => {
  const started = performance.now();
  const guarded = await beforeDeadline(run(joinArgv, { tokenDeadlineMs: 20, registerDebugToken: () => new Promise(() => {}) }), 1000);
  expect(guarded.settled).toBe(true);
  if (!guarded.settled) return;
  const { code, h, text } = guarded.value;
  expect(performance.now() - started).toBeLessThan(900);
  expect(code).toBe(1);
  expect(h.calls).toEqual([]);
  expect(h.files.size).toBe(0);
  expect(text).toContain("the command was not sent");
  expect(text).toContain("needs no --key");
  expect(text).not.toMatch(/unknown/i);
});

test("A2 a never-resolving exchange settles at the short deadline, releases the token and exits 1", async () => {
  const started = performance.now();
  const guarded = await beforeDeadline(run(["view", "--seat", "s1"], { tokenDeadlineMs: 20, exchangeDebugToken: () => new Promise(() => {}) }, {}, withSession), 1000);
  expect(guarded.settled).toBe(true);
  if (!guarded.settled) return;
  const { code, h, text } = guarded.value;
  expect(performance.now() - started).toBeLessThan(900);
  expect(code).toBe(1);
  expect(h.calls).toEqual([]);
  expect(h.events.at(-1)).toBe("release");
  expect(text).toContain("the command was not sent");
  expect(text).toContain("needs no --key");
  expect(text).not.toMatch(/unknown/i);
});

test("A2 an applied command with a hung delete prints its result once, warns once and exits 0 within the deadline", async () => {
  const args = ["command", "redraw", "--seat", "s1"];
  const baseline = await run(args, {}, {}, withSession);
  const started = performance.now();
  const guarded = await beforeDeadline(
    run(args, { tokenDeadlineMs: 20, registerDebugToken: async () => async () => new Promise(() => {}) }, {}, withSession),
    1000,
  );
  expect(guarded.settled).toBe(true);
  if (!guarded.settled) return;
  const { code, h, text } = guarded.value;
  expect(performance.now() - started).toBeLessThan(900);
  expect(code).toBe(0);
  expect(h.out).toEqual(baseline.h.out);
  expect(h.out).toHaveLength(1);
  const warnings = h.err.filter((line) => line.startsWith("playtest:"));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("run cleanup to sweep it");
  expect(warnings[0]).toMatch(/timed out/);
  expect(text).toContain("run cleanup to sweep it");
});

test("A3 register and exchange failures say the command was not sent and needs no --key, send no callable and leave the state byte-for-byte unchanged", async () => {
  const before = withSession["/state/s1.json"];
  const failures: [string, Partial<PlaytestDeps>][] = [
    ["register", { registerDebugToken: async () => { throw new Error(`ECONNRESET token ${SECRETS.debug}`); } }],
    ["exchange", { exchangeDebugToken: async () => { throw new Error(`401 UNAUTHENTICATED for ${DELETE_IDS.appId}`); } }],
  ];
  for (const [label, over] of failures) {
    for (const argv of [["command", "redraw", "--seat", "s1"], ["view", "--seat", "s1"]]) {
      const { code, h, text } = await run(argv, over, {}, withSession);
      expect(code).toBe(1);
      expect(label).toBeTruthy();
      expect(h.calls).toEqual([]);
      expect(h.out).toEqual([]);
      expect(h.files.get("/state/s1.json")).toBe(before);
      const err = h.err.join("\n");
      expect(err).toContain("the command was not sent");
      expect(err).toContain("needs no --key");
      expect(err).not.toMatch(/unknown/i);
      expect(err).not.toContain("re-run the same command");
      expect(err).not.toContain("retry safely");
      expect(text).not.toContain(DELETE_IDS.appId);
    }
  }
  const failedJoin = await run(joinArgv, { registerDebugToken: async () => { throw new Error("ECONNRESET"); } });
  expect(failedJoin.code).toBe(1);
  expect(failedJoin.h.calls).toEqual([]);
  expect(failedJoin.h.files.size).toBe(0);
  expect(failedJoin.h.err.join("\n")).toContain("the command was not sent and needs no --key");
});

test("A4 cleanup bounds listing and a hung or failed listing exits 1 at the short deadline", async () => {
  const started = performance.now();
  const hung = await beforeDeadline(run(["cleanup"], { tokenDeadlineMs: 20, listDebugTokens: () => new Promise(() => {}) }), 1000);
  expect(hung.settled).toBe(true);
  if (!hung.settled) return;
  expect(performance.now() - started).toBeLessThan(900);
  expect(hung.value.code).toBe(1);
  expect(hung.value.text).toMatch(/timed out after 20 ms/);

  const failed = await run(["cleanup"], { tokenDeadlineMs: 20, listDebugTokens: async () => { throw new Error("listing failed"); } });
  expect(failed.code).toBe(1);
  expect(failed.text).toContain("listing failed");
});

test("A5 cleanup delete is bounded at the short deadline and a failing delete leaks no token identifier", async () => {
  const old = new Date(NOW - 60 * 60 * 1000).toISOString();
  const listing = [{ name: DELETE_IDS.resourceName, displayName: `playtest-${old}` }];

  const started = performance.now();
  const hung = await beforeDeadline(
    run(["cleanup"], { tokenDeadlineMs: 20, listDebugTokens: async () => listing, deleteDebugToken: () => new Promise(() => {}) }),
    1000,
  );
  expect(hung.settled).toBe(true);
  if (!hung.settled) return;
  expect(performance.now() - started).toBeLessThan(900);
  expect(hung.value.code).toBe(1);
  expect(hung.value.text).toMatch(/timed out after 20 ms/);

  const leak = `DELETE /v1/${DELETE_IDS.resourceName} answered 404 Debug token resource ${DELETE_IDS.resourceId} for app ${DELETE_IDS.appId} in project ${DELETE_IDS.projectNumber}`;
  const failed = await run(["cleanup"], {
    tokenDeadlineMs: 500,
    listDebugTokens: async () => listing,
    deleteDebugToken: async () => {
      throw new Error(leak);
    },
  });
  expect(failed.code).toBe(1);
  for (const sentinel of [DELETE_IDS.resourceName, DELETE_IDS.resourceId, DELETE_IDS.appId, DELETE_IDS.appSuffix, DELETE_IDS.projectNumber]) {
    expect(failed.text).not.toContain(sentinel);
  }
  expect(failed.text).toContain("<redacted>");
});

// ---------------------------------------------------------------------------------------------------------------------
// T1-T8 (#189): per-seat locks, guarded all-seat teardown and deferred leave pending-join cleanup
// ---------------------------------------------------------------------------------------------------------------------

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const lockJson = (pid: number, host: string, startedAt = 1, v = 1): string => JSON.stringify({ v, pid, host, startedAt });

test("T1 a command holding s1.lock makes a concurrent command on the same seat exit 1 before any token/callable/write, leaving state and lock byte-for-byte unchanged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-lock-"));
  const io = fsStateIO();
  const entered = deferred();
  const proceed = deferred();
  let firstRun: Promise<number> | undefined;
  try {
    await io.write(join(dir, "s1.json"), SESSION);
    const first = harness({
      stateDir: dir,
      state: io,
      pid: 4001,
      host: "host-a",
      alive: () => true,
      refreshIdToken: async () => ({ idToken: SECRETS.id, refreshToken: SECRETS.refresh }),
      call: async () => {
        entered.resolve();
        await proceed.promise;
        return commanded;
      },
    });
    firstRun = main(["command", "redraw", "--seat", "s1"], first.deps);
    await entered.promise;
    const lockPath = join(dir, "s1.lock");
    const lockText = await io.read(lockPath);
    expect(lockText).not.toBeNull();
    if (lockText === null) {
      proceed.resolve();
      await firstRun;
      return;
    }
    const lockBefore = lockText;
    const stateBefore = await readFile(join(dir, "s1.json"), "utf8");

    let stateWrites = 0;
    let stateRemoves = 0;
    const second = harness({ stateDir: dir, state: io, pid: 4002, host: "host-a", alive: () => true });
    const baseState = second.deps.state;
    second.deps.state = {
      ...baseState,
      write: async (path, text) => {
        stateWrites += 1;
        return baseState.write(path, text);
      },
      remove: async (path) => {
        stateRemoves += 1;
        return baseState.remove(path);
      },
    };
    const code = await main(["command", "redraw", "--seat", "s1"], second.deps);
    expect(code).toBe(1);
    expect(second.calls).toEqual([]);
    expect(second.events).toEqual([]);
    expect(second.out).toEqual([]);
    expect(second.err).toHaveLength(1);
    expect((second.err[0] as string).startsWith("playtest: ")).toBe(true);
    expect(second.err[0]).toContain("seat s1 is in use by 4001");
    expect(stateWrites).toBe(0);
    expect(stateRemoves).toBe(0);
    expect(await readFile(join(dir, "s1.json"), "utf8")).toBe(stateBefore);
    expect(await io.read(lockPath)).toBe(lockBefore);
    expect((await io.list(dir)).sort()).toEqual(["s1.json", "s1.lock"]);

    proceed.resolve();
    expect(await firstRun).toBe(0);
    expect(first.out).toHaveLength(1);
    expect(await io.read(lockPath)).toBeNull();
  } finally {
    proceed.resolve();
    if (firstRun !== undefined) await firstRun.catch(() => 1);
    await rm(dir, { recursive: true, force: true });
  }
});

test("T2 a dead same-host pid, malformed lock or unknown version is taken over; live same-host and foreign-host locks are refused naming pid/host", async () => {
  for (const [label, staleLock] of [
    ["dead pid", lockJson(123, "host-a")],
    ["malformed", "{not json"],
    ["unknown version", lockJson(123, "host-a", 1, 2)],
  ] as const) {
    const dir = await mkdtemp(join(tmpdir(), "playtest-stale-"));
    const io = fsStateIO();
    try {
      await io.write(join(dir, "s1.json"), SESSION);
      await io.write(join(dir, "s1.lock"), staleLock);
      let observed = "";
      const h = harness({
        stateDir: dir,
        state: io,
        pid: 222,
        host: "host-a",
        alive: (pid) => pid !== 123,
        readViewDoc: async () => {
          observed = (await io.read(join(dir, "s1.lock"))) ?? "";
          return { status: 200, doc: viewDocs["playerNoDraftRegion"] };
        },
      });
      const code = await main(["view", "--seat", "s1"], h.deps);
      expect(`${label}: ${code}`).toBe(`${label}: 0`);
      expect(JSON.parse(observed)).toEqual({ v: 1, pid: 222, host: "host-a", startedAt: NOW });
      expect(await io.read(join(dir, "s1.lock"))).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  for (const [label, lockText, currentHost, alive, expected] of [
    ["live same-host", lockJson(123, "host-a", 1), "host-a", (pid: number) => pid === 123, "seat s1 is in use by 123"],
    ["foreign host", lockJson(123, "other-host", 1), "host-a", () => false, "seat s1 is in use by 123 on other-host"],
  ] as const) {
    const dir = await mkdtemp(join(tmpdir(), "playtest-refuse-"));
    const io = fsStateIO();
    try {
      await io.write(join(dir, "s1.json"), SESSION);
      await io.write(join(dir, "s1.lock"), lockText);
      const h = harness({ stateDir: dir, state: io, pid: 222, host: currentHost, alive });
      const code = await main(["view", "--seat", "s1"], h.deps);
      expect(`${label}: ${code}`).toBe(`${label}: 1`);
      expect(`${label}: ${h.calls.length}/${h.events.length}`).toBe(`${label}: 0/0`);
      expect(h.out).toEqual([]);
      expect(h.err).toHaveLength(1);
      expect((h.err[0] as string).startsWith("playtest: ")).toBe(true);
      expect(h.err[0]).toContain(expected);
      expect(await io.read(join(dir, "s1.json"))).toBe(SESSION);
      expect(await io.read(join(dir, "s1.lock"))).toBe(lockText);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("T2 processAlive treats EPERM as alive and ESRCH or no exception as dead/alive as reported", () => {
  const codeError = (code: string): Error => Object.assign(new Error(code), { code });
  expect(processAlive(123, () => true)).toBe(true);
  expect(processAlive(123, () => { throw codeError("EPERM"); })).toBe(true);
  expect(processAlive(123, () => { throw codeError("ESRCH"); })).toBe(false);
});

test("T3 StateIO.create is atomic, mode 0600; the lock is v1 with only v/pid/host/startedAt, mode 0600; release leaves a replaced lock untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-create-"));
  const dir2 = await mkdtemp(join(tmpdir(), "playtest-lockfields-"));
  const proceed = deferred();
  let running: Promise<number> | undefined;
  try {
    const io = fsStateIO();
    expect(typeof io.create).toBe("function");
    const created = await io.create(join(dir, "sub", "s1.lock"), "one");
    expect(created).toBe(true);
    const path = join(dir, "sub", "s1.lock");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "sub"))).mode & 0o777).toBe(0o700);
    expect(await readFile(path, "utf8")).toBe("one");
    expect(await io.list(join(dir, "sub"))).toEqual(["s1.lock"]);
    expect(await io.create(path, "two")).toBe(false);
    expect(await readFile(path, "utf8")).toBe("one");

    await io.write(join(dir2, "s1.json"), SESSION);
    const entered = deferred();
    const h = harness({
      stateDir: dir2,
      state: io,
      pid: 4100,
      host: "host-a",
      alive: (pid) => pid === 4100,
      refreshIdToken: async () => ({ idToken: SECRETS.id, refreshToken: SECRETS.refresh }),
      call: async () => {
        entered.resolve();
        await proceed.promise;
        return commanded;
      },
    });
    running = main(["command", "redraw", "--seat", "s1"], h.deps);
    await entered.promise;
    const lockPath = join(dir2, "s1.lock");
    const lockText = await io.read(lockPath);
    expect(lockText).not.toBeNull();
    if (lockText === null) {
      proceed.resolve();
      await running;
      return;
    }
    const lock = JSON.parse(lockText) as Record<string, unknown>;
    expect(Object.keys(lock).sort()).toEqual(["host", "pid", "startedAt", "v"]);
    expect(lock).toEqual({ v: 1, pid: 4100, host: "host-a", startedAt: NOW });
    expect((await stat(lockPath)).mode & 0o777).toBe(0o600);
    for (const secret of ALL) expect(`${secret}:${lockText.includes(secret)}`).toBe(`${secret}:false`);
    expect((await stat(join(dir2, "s1.json"))).mode & 0o777).toBe(0o600);
    expect((JSON.parse(await readFile(join(dir2, "s1.json"), "utf8")) as Record<string, unknown>)["v"]).toBe(1);

    const replacement = lockJson(9999, "replacement-host", 2);
    await io.write(lockPath, replacement);
    proceed.resolve();
    expect(await running).toBe(0);
    expect(await io.read(lockPath)).toBe(replacement);
  } finally {
    proceed.resolve();
    if (running !== undefined) await running.catch(() => 1);
    await rm(dir, { recursive: true, force: true });
    await rm(dir2, { recursive: true, force: true });
  }
});

test("T4 leave --seat and cleanup --seat remove state and lock; cleanup sweeps stale orphan locks and leaves live and foreign locks", async () => {
  const stale = lockJson(100, "test-host", 1);
  const live = lockJson(101, "test-host", 2);
  const foreign = lockJson(102, "other-host", 3);
  const seed = {
    "/state/a.json": SESSION,
    "/state/b.json": SESSION,
    "/state/dead.lock": stale,
    "/state/bad.lock": "{nope",
    "/state/live.lock": live,
    "/state/foreign.lock": foreign,
  };
  const swept = await run(["cleanup"], { alive: (pid) => pid === 101 }, {}, seed);
  expect(swept.code).toBe(0);
  expect([...swept.h.files.keys()].sort()).toEqual(["/state/a.json", "/state/b.json", "/state/foreign.lock", "/state/live.lock"]);

  const left = await run(["leave", "--seat", "a"], { alive: () => false }, {}, { "/state/a.json": SESSION, "/state/a.lock": stale });
  expect(left.code).toBe(0);
  expect([...left.h.files.keys()]).toEqual([]);

  const cleaned = await run(["cleanup", "--seat", "b"], { alive: () => false }, {}, { "/state/b.json": SESSION, "/state/b.lock": live });
  expect(cleaned.code).toBe(0);
  expect([...cleaned.h.files.keys()]).toEqual([]);
});

test("T5 leave --all and cleanup --all refuse over stored states: one playtest stderr line naming every seat and its game/pending state, no stdout, no effects, states and locks untouched", async () => {
  const pending = JSON.stringify({ v: 1, project: PROJECT, joinKey: SECRETS.joinKey, joinTarget: "bcdf", joinName: "Bot" });
  const lock = lockJson(777, "other-host", 1);
  for (const argv of [["leave", "--all"], ["cleanup", "--all"]]) {
    const h = harness();
    const seed: Record<string, string> = { "/state/a.json": SESSION, "/state/b.json": pending, "/state/a.lock": lock };
    for (const [k, v] of Object.entries(seed)) h.files.set(k, v);
    const boom = (): never => {
      throw new Error("an effect ran during the --all refusal");
    };
    h.deps.state = { ...h.deps.state, write: boom, create: boom, remove: boom, removeIf: boom };
    h.deps.registerDebugToken = boom;
    h.deps.exchangeDebugToken = boom;
    h.deps.call = boom;
    h.deps.signInWithCustomToken = boom;
    h.deps.refreshIdToken = boom;
    h.deps.readViewDoc = boom;
    h.deps.readRoundDoc = boom;
    h.deps.listDebugTokens = boom;
    h.deps.deleteDebugToken = boom;
    const code = await main(argv, h.deps);
    expect(`${argv.join(" ")}: ${code}`).toBe(`${argv.join(" ")}: 1`);
    expect(h.out).toEqual([]);
    expect(h.err).toHaveLength(1);
    const line = h.err[0] as string;
    expect(line.startsWith("playtest: ")).toBe(true);
    expect(line).not.toContain("\n");
    expect(line).toContain(`a (game ${GID})`);
    expect(line).toContain("b (pending join)");
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.deleted).toEqual([]);
    expect([...h.files.keys()].sort()).toEqual(["/state/a.json", "/state/a.lock", "/state/b.json"]);
    for (const [k, v] of Object.entries(seed)) expect(`${k}:${h.files.get(k) === v}`).toBe(`${k}:true`);
  }
});

test("T6 leave --all --force and cleanup --all --force perform today's behavior and remove locks; per-seat --force overrides a live lock; bare cleanup --force is a usage error", async () => {
  const liveLock = lockJson(999, "other-host", 5);
  const seed = { "/state/a.json": SESSION, "/state/b.json": SESSION, "/state/a.lock": liveLock, "/state/b.lock": liveLock, "/state/notes.txt": "keep" };
  const left = await run(["leave", "--all", "--force"], {}, {}, seed);
  expect(left.code).toBe(0);
  expect(left.h.calls.filter((c) => c.name === "command")).toHaveLength(2);
  expect([...left.h.files.keys()]).toEqual(["/state/notes.txt"]);

  const seed2 = { "/state/a.json": SESSION, "/state/b.json": SESSION, "/state/a.lock": liveLock, "/state/b.lock": liveLock };
  const cleaned = await run(["cleanup", "--all", "--force"], {}, {}, seed2);
  expect(cleaned.code).toBe(0);
  expect([...cleaned.h.files.keys()]).toEqual([]);
  expect(JSON.parse(cleaned.h.out.join("\n"))).toEqual({ ok: true, removedSeats: ["a", "b"], deletedDebugTokens: 0 });

  const single = await run(
    ["leave", "--seat", "s1", "--force"],
    { alive: () => true },
    {},
    { "/state/s1.json": SESSION, "/state/s1.lock": lockJson(999, "test-host", 5) },
  );
  expect(single.code).toBe(0);
  expect(single.h.calls.filter((c) => c.name === "command")).toHaveLength(1);
  expect([...single.h.files.keys()]).toEqual([]);

  const singleClean = await run(
    ["cleanup", "--seat", "s1", "--force"],
    { alive: () => true },
    {},
    { "/state/s1.json": SESSION, "/state/s1.lock": lockJson(999, "test-host", 5) },
  );
  expect(singleClean.code).toBe(0);
  expect([...singleClean.h.files.keys()]).toEqual([]);
  expect(JSON.parse(singleClean.h.out.join("\n"))).toEqual({ ok: true, removedSeats: ["s1"], deletedDebugTokens: 0 });

  for (const argv of [
    ["cleanup", "--force"],
    ["leave", "--force"],
    ["cleanup", "--force", "--state", "/state/other.json"],
    ["leave", "--force", "--state", "/state/other.json"],
  ]) {
    const bare = await run(argv);
    expect(`${argv.join(" ")}: ${bare.code}`).toBe(`${argv.join(" ")}: 2`);
    expect(bare.h.calls).toEqual([]);
    expect(bare.h.events).toEqual([]);
    expect([...bare.h.files.keys()]).toEqual([]);
    expect(bare.h.err.join("")).toContain("--force");
  }

  for (const argv of [["view", "--force"], ["join", "--force"], ["command", "redraw", "--force"], ["rejoin", "--force"]]) {
    const r = await run([...argv, "--seat", "s1"], {}, {}, withSession);
    expect(`${argv.join(" ")}: ${r.code}`).toBe(`${argv.join(" ")}: 2`);
    expect(r.h.calls).toEqual([]);
  }
});

test("T7 with no states leave --all and cleanup --all behave as today, twice in a row", async () => {
  for (let i = 0; i < 2; i += 1) {
    const l = await run(["leave", "--all"]);
    expect(l.code).toBe(0);
    expect(l.h.calls).toEqual([]);
    expect(l.h.events).toEqual([]);
    expect(l.h.out).toEqual([]);
    const c = await run(["cleanup", "--all"]);
    expect(c.code).toBe(0);
    expect(c.h.events).toEqual([]);
    expect(JSON.parse(c.h.out.join("\n"))).toEqual({ ok: true, removedSeats: [], deletedDebugTokens: 0 });
  }
});

test("T8 lock contention, --all refusal and force failure output is redacted; leave pending-join cleanup is deferred until token acquisition succeeds", async () => {
  const contention = await run(
    ["view", "--seat", "s1"],
    { host: "test-host", alive: () => true },
    {},
    { "/state/s1.json": SESSION, "/state/s1.lock": lockJson(123, SECRETS.refresh, 1) },
  );
  expect(contention.code).toBe(1);
  for (const secret of ALL) expect(`${secret}:${contention.text.includes(secret)}`).toBe(`${secret}:false`);
  expect(contention.h.err.join("\n")).toContain("seat s1 is in use by 123 on <redacted>");

  const weird = JSON.stringify({ v: 1, project: PROJECT, gameId: SECRETS.id, playerId: P1, refreshToken: SECRETS.id, rejoinSecret: SECRETS.secret });
  const refusal = await run(["cleanup", "--all"], {}, {}, { "/state/s1.json": weird });
  expect(refusal.code).toBe(1);
  for (const secret of ALL) expect(`${secret}:${refusal.text.includes(secret)}`).toBe(`${secret}:false`);
  expect(refusal.h.err.join("\n")).toContain("s1 (game <redacted>)");

  const echoed = await run(
    ["leave", "--all", "--force"],
    { call: async () => { throw new Error(`boom ${SECRETS.refresh}`); } },
    {},
    { "/state/s1.json": SESSION },
  );
  expect(echoed.code).toBe(1);
  for (const secret of ALL) expect(`${secret}:${echoed.text.includes(secret)}`).toBe(`${secret}:false`);
  expect(echoed.text).toContain("<redacted>");

  const old = new Date(NOW - 60 * 60 * 1000).toISOString();
  const cleanupLeak = `DELETE /v1/${DELETE_IDS.resourceName} answered 404 Debug token resource ${DELETE_IDS.resourceId} for app ${DELETE_IDS.appId} in project ${DELETE_IDS.projectNumber}`;
  const cleanupEchoed = await run(
    ["cleanup", "--all", "--force"],
    {
      listDebugTokens: async () => [{ name: DELETE_IDS.resourceName, displayName: `playtest-${old}` }],
      deleteDebugToken: async () => { throw new Error(cleanupLeak); },
    },
    {},
    { "/state/s1.json": SESSION },
  );
  expect(cleanupEchoed.code).toBe(1);
  expect(cleanupEchoed.h.files.has("/state/s1.json")).toBe(false);
  for (const sentinel of [DELETE_IDS.resourceName, DELETE_IDS.resourceId, DELETE_IDS.appId, DELETE_IDS.appSuffix, DELETE_IDS.projectNumber]) {
    expect(cleanupEchoed.text).not.toContain(sentinel);
  }
  expect(cleanupEchoed.text).toContain("<redacted>");

  const pendingText = JSON.stringify({ v: 1, project: PROJECT, joinKey: SECRETS.joinKey, joinTarget: "bcdf", joinName: "Bot" });
  for (const [label, over] of [
    ["register", { registerDebugToken: async () => { throw new Error(`ECONNRESET token ${SECRETS.debug}`); } }],
    ["exchange", { exchangeDebugToken: async () => { throw new Error(`401 UNAUTHENTICATED for ${DELETE_IDS.appId}`); } }],
  ] as [string, Partial<PlaytestDeps>][]) {
    const { code, h, text } = await run(["leave", "--seat", "s1"], over, {}, { "/state/s1.json": pendingText });
    expect(`${label}: ${code}`).toBe(`${label}: 1`);
    expect(h.calls).toEqual([]);
    expect(h.out).toEqual([]);
    expect(h.files.get("/state/s1.json")).toBe(pendingText);
    const err = h.err.join("\n");
    expect(err).toContain("the command was not sent");
    expect(err).toContain("needs no --key");
    expect(`${label}: ${text.includes(DELETE_IDS.appId)}`).toBe(`${label}: false`);
    expect(`${label}: ${text.includes(SECRETS.debug)}`).toBe(`${label}: false`);
    expect(h.files.has("/state/s1.lock")).toBe(false);
  }

  const success = await run(["leave", "--seat", "s1"], {}, {}, { "/state/s1.json": pendingText });
  expect(success.code).toBe(0);
  expect(success.h.files.has("/state/s1.json")).toBe(false);
  expect(success.h.events).toEqual([`register:${SECRETS.debug}`, `exchange:${SECRETS.debug}`, "release"]);
  expect(JSON.parse(success.h.out.join("\n"))).toEqual({ ok: true, seat: "s1", left: false, note: "no seat was held; removed the pending join" });
});

test("T9 StateIO.removeIf removes only the expected record and leaves no quarantine file; stale takeover race lets only one contender proceed and the other re-reads and refuses the fresh lock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-removeif-"));
  const io = fsStateIO();
  try {
    const path = join(dir, "x.lock");
    expect(typeof io.removeIf).toBe("function");
    await io.write(path, "a");
    expect(await io.removeIf(path, "b")).toBe(false);
    expect(await io.read(path)).toBe("a");
    expect(await io.list(dir)).toEqual(["x.lock"]);
    expect(await io.removeIf(path, "a")).toBe(true);
    expect(await io.read(path)).toBeNull();
    expect(await io.removeIf(path, "a")).toBe(false);
    expect(await io.list(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const raceDir = await mkdtemp(join(tmpdir(), "playtest-stale-race-"));
  try {
    await io.write(join(raceDir, "s1.json"), SESSION);
    const stale = lockJson(123, "host-a", 1);
    await io.write(join(raceDir, "s1.lock"), stale);
    const lockPath = join(raceDir, "s1.lock");
    const readCaptured = deferred();
    const resumeRead = deferred();
    let paused = false;
    const stateA: StateIO = {
      ...io,
      read: async (path) => {
        const text = await io.read(path);
        if (path === lockPath && !paused) {
          paused = true;
          readCaptured.resolve();
          await resumeRead.promise;
        }
        return text;
      },
    };
    const bInside = deferred();
    const releaseB = deferred();
    const alive = (pid: number): boolean => pid === 224;
    const a = harness({ stateDir: raceDir, state: stateA, pid: 223, host: "host-a", alive });
    const b = harness({
      stateDir: raceDir,
      state: io,
      pid: 224,
      host: "host-a",
      alive,
      readViewDoc: async () => {
        bInside.resolve();
        await releaseB.promise;
        return { status: 200, doc: viewDocs["playerNoDraftRegion"] };
      },
    });
    let runA: Promise<number> | undefined;
    let runB: Promise<number> | undefined;
    try {
      runA = main(["view", "--seat", "s1"], a.deps);
      await readCaptured.promise;
      runB = main(["view", "--seat", "s1"], b.deps);
      await bInside.promise;
      const freshLock = await io.read(lockPath);
      expect(freshLock).not.toBeNull();
      resumeRead.resolve();
      expect(await runA).toBe(1);
      expect(a.err).toHaveLength(1);
      expect(a.err[0]).toContain("seat s1 is in use by 224");
      expect(a.calls).toEqual([]);
      expect(await io.read(lockPath)).toBe(freshLock);
      releaseB.resolve();
      expect(await runB).toBe(0);
      expect(await io.read(lockPath)).toBeNull();
    } finally {
      resumeRead.resolve();
      releaseB.resolve();
      if (runA !== undefined) await runA.catch(() => 1);
      if (runB !== undefined) await runB.catch(() => 1);
    }
  } finally {
    await rm(raceDir, { recursive: true, force: true });
  }
});

test("T9b two --force contenders that read the same live lock let only one proceed; the loser re-reads and refuses the winner's fresh lock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-force-race-"));
  const io = fsStateIO();
  const lockPath = join(dir, "s1.lock");
  try {
    await io.write(join(dir, "s1.json"), SESSION);
    await io.write(lockPath, lockJson(999, "host-a", 1));
    const readCaptured = deferred();
    const resumeRead = deferred();
    let paused = false;
    const stateA: StateIO = {
      ...io,
      read: async (path) => {
        const text = await io.read(path);
        if (path === lockPath && !paused) {
          paused = true;
          readCaptured.resolve();
          await resumeRead.promise;
        }
        return text;
      },
    };
    const bInside = deferred();
    const releaseB = deferred();
    const alive = (pid: number): boolean => pid === 999 || pid === 224;
    const a = harness({ stateDir: dir, state: stateA, pid: 223, host: "host-a", alive });
    const b = harness({
      stateDir: dir,
      state: io,
      pid: 224,
      host: "host-a",
      alive,
      call: async () => {
        bInside.resolve();
        await releaseB.promise;
        return commanded;
      },
    });
    let runA: Promise<number> | undefined;
    let runB: Promise<number> | undefined;
    try {
      runA = main(["leave", "--seat", "s1", "--force"], a.deps);
      await readCaptured.promise;
      runB = main(["leave", "--seat", "s1", "--force"], b.deps);
      await bInside.promise;
      const freshLock = await io.read(lockPath);
      expect(freshLock).not.toBeNull();
      resumeRead.resolve();
      expect(await runA).toBe(1);
      expect(a.err).toHaveLength(1);
      expect(a.err[0]).toContain("seat s1 is in use by 224");
      expect(a.calls).toEqual([]);
      expect(await io.read(lockPath)).toBe(freshLock);
      releaseB.resolve();
      expect(await runB).toBe(0);
      expect(await io.read(lockPath)).toBeNull();
    } finally {
      resumeRead.resolve();
      releaseB.resolve();
      if (runA !== undefined) await runA.catch(() => 1);
      if (runB !== undefined) await runB.catch(() => 1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("T10 releaseLock removes only the content it read: a lock swapped after release's read and before its remove is left untouched", async () => {
  const replacement = lockJson(9999, "replacement-host", 2);
  const h = harness();
  h.files.set("/state/s1.json", SESSION);
  const base = h.deps.state;
  const readCaptured = deferred();
  const resume = deferred();
  let paused = false;
  h.deps.state = {
    ...base,
    read: async (path) => {
      const text = await base.read(path);
      if (path === "/state/s1.lock" && !paused) {
        paused = true;
        readCaptured.resolve();
        await resume.promise;
      }
      return text;
    },
  };
  const run = main(["view", "--seat", "s1"], h.deps);
  await readCaptured.promise;
  h.files.set("/state/s1.lock", replacement);
  resume.resolve();
  expect(await run).toBe(0);
  expect(h.files.get("/state/s1.lock")).toBe(replacement);
});

test("T11 cleanup's stale-lock sweep removes only the classified stale content: a fresh live lock replaced between sweep's read and remove is left untouched", async () => {
  const stale = lockJson(100, "test-host", 1);
  const fresh = lockJson(111, "test-host", 2);
  const h = harness({ alive: (pid) => pid === 111 });
  h.files.set("/state/dead.lock", stale);
  const base = h.deps.state;
  const readCaptured = deferred();
  const resume = deferred();
  let paused = false;
  h.deps.state = {
    ...base,
    read: async (path) => {
      const text = await base.read(path);
      if (path === "/state/dead.lock" && !paused) {
        paused = true;
        readCaptured.resolve();
        await resume.promise;
      }
      return text;
    },
  };
  const run = main(["cleanup"], h.deps);
  await readCaptured.promise;
  h.files.set("/state/dead.lock", fresh);
  resume.resolve();
  expect(await run).toBe(0);
  expect(h.files.get("/state/dead.lock")).toBe(fresh);
});

test("T13 lock teardown is ownership-checked: a replacement lock survives leave --seat release and leave --all --force conditional removal", async () => {
  const replacement = lockJson(9999, "replacement-host", 2);
  // Per-seat leave: lock swapped during the call; removeSeatState removes state only and releaseLock keeps the replacement.
  const single = harness();
  single.files.set("/state/s1.json", SESSION);
  single.deps.call = async () => {
    single.files.set("/state/s1.lock", replacement);
    return commanded;
  };
  expect(await main(["leave", "--seat", "s1"], single.deps)).toBe(0);
  expect(single.files.has("/state/s1.json")).toBe(false);
  expect(single.files.get("/state/s1.lock")).toBe(replacement);

  // leave --all --force is lockless: its lock removal reads the record and removes it conditionally; a swap before
  // removeIf leaves the replacement untouched.
  const h = harness();
  h.files.set("/state/s1.json", SESSION);
  const oldLock = lockJson(999, "other-host", 1);
  h.files.set("/state/s1.lock", oldLock);
  const base = h.deps.state;
  const readCaptured = deferred();
  const resume = deferred();
  let paused = false;
  h.deps.state = {
    ...base,
    read: async (path) => {
      const text = await base.read(path);
      if (path === "/state/s1.lock" && !paused) {
        paused = true;
        readCaptured.resolve();
        await resume.promise;
      }
      return text;
    },
  };
  const all = main(["leave", "--all", "--force"], h.deps);
  await readCaptured.promise;
  h.files.set("/state/s1.lock", replacement);
  resume.resolve();
  expect(await all).toBe(0);
  expect(h.files.has("/state/s1.json")).toBe(false);
  expect(h.files.get("/state/s1.lock")).toBe(replacement);

  // The failure branch of leave --all --force also removes the classified lock when it is not replaced.
  const failed = await run(
    ["leave", "--all", "--force"],
    { call: async () => { throw new Error("network down"); } },
    {},
    { "/state/s1.json": SESSION, "/state/s1.lock": lockJson(888, "other-host", 1) },
  );
  expect(failed.code).toBe(1);
  expect(failed.h.files.has("/state/s1.json")).toBe(true);
  expect(failed.h.files.has("/state/s1.lock")).toBe(false);
});

test("T14 cleanup sweeps orphan .claim/.tmp files with dead pids or aged foreign records and never a live process temp", async () => {
  const aged = NOW - 6 * 60 * 1000;
  const files: Record<string, string> = {
    "/state/s1.lock.100.00000000-0000-4000-8000-000000000001.claim": lockJson(100, "test-host", 1),
    "/state/s1.json.102.tmp": SESSION,
    "/state/s1.lock.101.00000000-0000-4000-8000-000000000002.tmp": lockJson(101, "test-host", 2),
    "/state/s2.lock.103.00000000-0000-4000-8000-000000000003.claim": lockJson(103, "other-host", 3),
    "/state/s3.lock.104.00000000-0000-4000-8000-000000000004.claim": lockJson(104, "other-host", 4),
    "/state/s4.lock.105.00000000-0000-4000-8000-000000000005.tmp": lockJson(105, "test-host", 5),
  };
  const mtimes: Record<string, number> = {
    "/state/s1.lock.100.00000000-0000-4000-8000-000000000001.claim": NOW,
    "/state/s1.json.102.tmp": NOW,
    "/state/s1.lock.101.00000000-0000-4000-8000-000000000002.tmp": aged, // live pid is still protected
    "/state/s2.lock.103.00000000-0000-4000-8000-000000000003.claim": NOW - 1000, // fresh foreign record kept
    "/state/s3.lock.104.00000000-0000-4000-8000-000000000004.claim": aged,
    "/state/s4.lock.105.00000000-0000-4000-8000-000000000005.tmp": aged, // dead pid with aged host record removed
  };
  const h = harness({ alive: (pid) => pid === 101, now: () => NOW });
  for (const [k, v] of Object.entries(files)) h.files.set(k, v);
  const base = h.deps.state;
  h.deps.state = { ...base, mtime: async (path) => mtimes[path] ?? null };
  expect(await main(["cleanup"], h.deps)).toBe(0);
  expect([...h.files.keys()].sort()).toEqual([
    "/state/s1.lock.101.00000000-0000-4000-8000-000000000002.tmp",
    "/state/s2.lock.103.00000000-0000-4000-8000-000000000003.claim",
  ]);
  expect(await main(["cleanup"], h.deps)).toBe(0);
  expect([...h.files.keys()].sort()).toEqual([
    "/state/s1.lock.101.00000000-0000-4000-8000-000000000002.tmp",
    "/state/s2.lock.103.00000000-0000-4000-8000-000000000003.claim",
  ]);
});

test("T12 StateIO.create removes its temp file when write or chmod fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-create-fail-"));
  try {
    const failingWrite = fsStateIO({
      writeFile: async (path, text, opts) => {
        await writeFile(path, text, opts);
        throw new Error("write failed");
      },
    });
    await expect(failingWrite.create(join(dir, "a.lock"), "one")).rejects.toThrow("write failed");
    expect(await failingWrite.list(dir)).toEqual([]);

    const failingChmod = fsStateIO({
      chmod: async () => {
        throw new Error("chmod failed");
      },
    });
    await expect(failingChmod.create(join(dir, "b.lock"), "two")).rejects.toThrow("chmod failed");
    expect(await failingChmod.list(dir)).toEqual([]);

    const io = fsStateIO();
    const ro = join(dir, "ro");
    await io.write(join(ro, "placeholder"), "x");
    await chmod(ro, 0o500);
    try {
      await expect(io.create(join(ro, "c.lock"), "three")).rejects.toThrow();
      expect((await io.list(ro)).sort()).toEqual(["placeholder"]);
    } finally {
      await chmod(ro, 0o700);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
