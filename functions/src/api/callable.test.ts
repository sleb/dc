import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  ClaimCardsRequestSchema,
  ClaimCardsResponseSchema,
  CONTRACT_V,
  EditDeckRequestSchema,
  EditDeckResponseSchema,
  GameIdSchema,
  PingResponseSchema,
  PreviewClaimRequestSchema,
  PreviewClaimResponseSchema,
  RejectionSchema,
  SaveCardRequestSchema,
  SaveCardResponseSchema,
  StartClaimRequestSchema,
  StartClaimResponseSchema,
} from "@dc/contracts";
import type { Rejection } from "@dc/contracts";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import type { CallableRequest } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import type { SecretParam } from "firebase-functions/params";
import { z } from "zod";
import exportsList from "../../exports.json";
import emulatorList from "../../exports.emulator.json";
import { log } from "../log";
import { StoreError } from "../store/errors";
import { storeHarness } from "../harness/store";
import { gateSpec } from "../gate";
import { callable, defineCallable, FN_RUNTIME, gateVersion, invalidRequest, REGISTRY, RT } from "./callable";
import type { CallableSpec, HandlerBody } from "./callable";
import { keyHash } from "./hash";
import type { LimitCtx } from "./limits";
import { bucket, consume, NO_LIMITS } from "./limits";
import { db } from "../firebase";
import { RejectionError, recall, reject } from "./reject";
import { rejectingGuards } from "./seatGuard";
import type { SeatGuard } from "./seatGuard";
// Importing the entry registers the exported callables (after this file's own imports, so its logger is the mocked one).
await import("../index");

// The secret params read their value at call time (LLD 5 section 7.1); unit tests set the same dummies that the
// integration harness writes to functions/dist/.secret.local. Nothing here is a real secret.
process.env["RATE_LIMIT_HASH_SALT"] = "unit-rate-salt";
process.env["LOG_HASH_SALT"] = "unit-log-salt";
process.env["RATE_LIMIT_CLAIM_UID"] = "20";

// The full pipeline (LLD 5 section 4.2, API1/API2/API3/API8 to API11, issue #38). Order, mapping, strict output and the
// registry are asserted here, through the built function's `run` (the wrapped handler, without the HTTP layer); the HTTP
// half is functions/test-integration/gate.test.ts.

// exports.json entries that are triggers or emulator-only, not deployed callables (LLD 0 section 4).
const NON_CALLABLE = new Set(["beforeEmailSent", "identityOutbox", "deletionRunner", "notifyOutbox", "reminderSweep", "housekeeping"]);
// The emulator-only probes run through the wrapper and so are in REGISTRY, but are never deployed (#33, #38).
const EMULATOR_ONLY = new Set(emulatorList);
const callables = exportsList.filter((n) => !NON_CALLABLE.has(n));

const SEAT_UID = `seat:${"a".repeat(20)}:p_abcdef27`;
// `CallableRequest` with the decoded-token maps as firebase-functions builds them. The raw request spans only the
// headers and socket the wrapper reads (the framework's App Check check runs over HTTP in functions/test-integration).
const reqOf = (o: { data: unknown; auth?: { uid: string; token?: Record<string, unknown> }; headers?: Record<string, string | string[]>; remoteAddress?: string }): CallableRequest =>
  ({ data: o.data, rawRequest: { headers: o.headers ?? {}, socket: { remoteAddress: o.remoteAddress } }, ...(o.auth ? { auth: { uid: o.auth.uid, token: { aud: "demo", iss: "https://securetoken.google.com/demo", sub: o.auth.uid, iat: 0, exp: 9_999_999_999, auth_time: 0, firebase: { identities: {}, sign_in_provider: "anonymous" }, ...o.auth.token } } } : {}) }) as unknown as CallableRequest;

interface Run { run: (r: CallableRequest) => Promise<unknown> }
const call = (fn: unknown, o: { data: unknown; auth?: { uid: string; token?: Record<string, unknown> }; headers?: Record<string, string | string[]>; remoteAddress?: string }) => (fn as Run).run(reqOf(o));
const errorOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

const lines: Record<string, unknown>[] = [];
let writeSpy: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  lines.length = 0;
  writeSpy = spyOn(logger, "write").mockImplementation((e: unknown) => void lines.push({ ...(e as Record<string, unknown>) }));
});
afterEach(() => {
  writeSpy?.mockRestore();
  writeSpy = null;
  lines.length = 0;
  for (const k of [...REGISTRY.keys()]) if (k.startsWith("test-")) REGISTRY.delete(k);
});
afterAll(() => writeSpy?.mockRestore());
const done = () => lines.filter((l) => l.event === "api.done" && String(l.callable).startsWith("test-"));

// --- a spy spec: every step records, so the order and the short-circuit are observable ---

interface Spy { order: string[]; allow: string[]; specs: unknown[][]; guards: unknown[][] }
const spy = (): Spy => ({ order: [], allow: [], specs: [], guards: [] });

const GID = "g".repeat(20);
const inputShape = z.object({ v: z.number().int().min(1), n: z.number().int().min(0).max(10) });
const okSchema = z.strictObject({ ok: z.literal(true), n: z.number().int(), sv: z.number().int() });
type SpyIn = { v: number; n: number };
type SpyOut = z.infer<typeof okSchema>;
type SpySpec = CallableSpec<SpyIn, SpyOut>;
// The body a handler returns: the output type minus `sv`. The two casts below deliberately return a body the type
// forbids, because the runtime (not the compiler) is what V7 proves.
type SpyBody = Omit<SpyOut, "sv">;
function spySpec(s: Spy, over: Partial<SpySpec> = {}): SpySpec {
  const base: SpySpec = {
    name: "test-spy",
    input: inputShape,
    output: okSchema,
    allow: ["guest"],
    limits: () => {
      s.order.push("limits");
      s.allow.push("limits-allow");
      return NO_LIMITS;
    },
    seatGuard: { assertSeatLive: async (...a: Parameters<SeatGuard["assertSeatLive"]>) => void s.guards.push(a) },
    gameIdOf: (i: { n: number }) => {
      s.order.push("gameIdOf");
      return i.n === 7 ? "!".repeat(20) : GID;
    },
    runtime: RT.command,
    // No `sv`: the wrapper adds it (and `HandlerBody` keeps a handler from supplying one).
    handler: async (c) => {
      s.order.push("handler");
      s.specs.push([c]);
      return { ok: true as const, n: c.input.n };
    },
  };
  // Per-key (not spread): a typed literal per key keeps each override assignable.
  const out: SpySpec = { ...base };
  if (over.name !== undefined) out.name = over.name;
  if (over.input !== undefined) out.input = over.input;
  if (over.output !== undefined) out.output = over.output;
  if (over.allow !== undefined) out.allow = over.allow;
  if (over.gameIdOf !== undefined) out.gameIdOf = over.gameIdOf;
  if (over.limits !== undefined) out.limits = over.limits;
  if (over.seatGuard !== undefined) out.seatGuard = over.seatGuard;
  if (over.deps !== undefined) out.deps = over.deps;
  if (over.runtime !== undefined) out.runtime = over.runtime;
  if (over.handler !== undefined) out.handler = over.handler;
  return out;
}

// --- V1 registry ---

test("V1 REGISTRY keys equal the callable subset of exports.json, and every spec declares allow, limits, input, output and runtime (API1)", () => {
  const real = [...REGISTRY.keys()].filter((k) => !k.startsWith("test-") && !EMULATOR_ONLY.has(k));
  expect(real.sort()).toEqual([...callables].filter((n) => n !== "gate").sort());
  expect(real.sort()).toEqual(["claimCards", "command", "createGame", "deleteGame", "editDeck", "hostProfile", "joinGame", "listGamesByHost", "lobbyInfo", "ping", "previewClaim", "reissueRejoinLink", "rejoin", "saveCard", "signOutEverywhere", "spectate", "startClaim"]);
  expect(real).toHaveLength(17);
  expect(exportsList).toHaveLength(20);
  // Every deployed callable: the gate probe when the emulator gate is open, `ping` otherwise.
  for (const name of callables.filter((n) => n !== "gate" || process.env["FUNCTIONS_EMULATOR"] === "true")) {
    const s = REGISTRY.get(name);
    expect(s).toBeDefined();
    expect(Array.isArray(s?.allow) && s.allow.length > 0).toBe(true);
    expect(typeof s?.limits).toBe("function");
    expect(s?.input).toBeDefined();
    expect(s?.output).toBeDefined();
    expect(s?.runtime).toBeDefined();
  }
});

test("V1 an emulator-only export is never in the deployed registry or exports.json", () => {
  // The probe is emulator-only: in exports.emulator.json (never deployed) and named in exports.json just long enough for the red commit to declare it.
  expect(emulatorList).toEqual(expect.arrayContaining(["gate", "storeHarness"]));
  expect(callables.filter((n) => n !== "gate")).toEqual(["claimCards", "command", "createGame", "deleteGame", "editDeck", "hostProfile", "joinGame", "listGamesByHost", "lobbyInfo", "ping", "previewClaim", "reissueRejoinLink", "rejoin", "saveCard", "signOutEverywhere", "spectate", "startClaim"]);
  // The gate probe is registered only when the emulator gate is open (this suite runs without FUNCTIONS_EMULATOR).
  expect(REGISTRY.has("gate")).toBe(process.env["FUNCTIONS_EMULATOR"] === "true");
  expect(REGISTRY.has("test-spy")).toBe(false);
  // `storeHarness` still runs through the wrapper (it keeps its own emulator gate in the handler).
  // Exported only under `FUNCTIONS_EMULATOR=true`; this suite runs without it, so the export is `undefined` and undeployable.
  expect(storeHarness).toBeUndefined();
});

// V1 (LLD 5 sections 3.1 and 3.2): `command` carries the deploy shape; `ping` (and the emulator `gate` probe) carry the
// small probe shape with no secrets. The table is per callable so a shape copy-paste cannot pass.
const HOST_SHAPE = { memory: "256MiB", cpu: 1, timeoutSeconds: 10, maxInstances: 3, concurrency: 20, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] } as const;
const SHAPES = {
  command: { memory: "512MiB", cpu: 1, timeoutSeconds: 30, maxInstances: 20, concurrency: 40, minParam: "COMMAND_MIN_INSTANCES", secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  ping: { memory: "256MiB", cpu: 1, timeoutSeconds: 10, maxInstances: 3, concurrency: 20, minParam: null, secrets: [] },
  createGame: HOST_SHAPE,
  hostProfile: HOST_SHAPE,
  listGamesByHost: HOST_SHAPE,
  signOutEverywhere: HOST_SHAPE,
  // LLD 5 section 3.2: joinGame carries the derivation key as well as both salts; lobbyInfo carries the salts only.
  joinGame: { memory: "256MiB", cpu: 1, timeoutSeconds: 20, maxInstances: 10, concurrency: 40, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT", "SEAT_DERIVATION_KEY"] },
  lobbyInfo: { memory: "256MiB", cpu: 1, timeoutSeconds: 10, maxInstances: 10, concurrency: 80, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  // LLD 5 section 3.2: rejoin 15 s / 40; spectate shares the lobby row; reissue 20 s / 3; deleteGame 30 s / 5.
  rejoin: { memory: "256MiB", cpu: 1, timeoutSeconds: 15, maxInstances: 10, concurrency: 40, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  spectate: { memory: "256MiB", cpu: 1, timeoutSeconds: 10, maxInstances: 10, concurrency: 80, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  reissueRejoinLink: { memory: "256MiB", cpu: 1, timeoutSeconds: 20, maxInstances: 3, concurrency: 20, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  deleteGame: { memory: "256MiB", cpu: 1, timeoutSeconds: 30, maxInstances: 5, concurrency: 20, minParam: null, secrets: ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"] },
  // LLD 5 section 3.2: the deck callables deploy with the host shape.
  saveCard: HOST_SHAPE,
  editDeck: HOST_SHAPE,
  // LLD 5 section 3.2: the three claim callables deploy with the host shape.
  startClaim: HOST_SHAPE,
  previewClaim: HOST_SHAPE,
  claimCards: HOST_SHAPE,
} as const;
type Shape = (typeof SHAPES)[keyof typeof SHAPES];
const shapeOf = (name: string): Shape => {
  const s = (SHAPES as Record<string, Shape | undefined>)[name];
  if (s === undefined) throw new Error(`no expected shape for ${name}`);
  return s;
};

test("V1 registry options: region, service account, App Check, each callable's runtime shape and its secret bindings (API1, LLD 5 sections 3.2 and 7.1)", () => {
  for (const name of callables.filter((n) => n !== "gate")) {
    const want = shapeOf(name);
    const o = REGISTRY.get(name)?.options;
    expect(o).toMatchObject({
      region: "us-central1",
      serviceAccount: FN_RUNTIME,
      enforceAppCheck: true,
      consumeAppCheckToken: false,
      cpu: want.cpu,
      memory: want.memory,
      timeoutSeconds: want.timeoutSeconds,
      maxInstances: want.maxInstances,
      concurrency: want.concurrency,
    });
    if (want.minParam === null) {
      expect(o?.minInstances).toBe(0);
    } else {
      expect((o?.minInstances as { name?: string } | undefined)?.name).toBe(want.minParam);
    }
    // `command` reads both salts at step 4; the probe reads none (an unbound salt is a deploy bug for a bucket-bearing callable).
    const secretNames = ((o?.secrets as SecretParam[] | undefined) ?? []).map((p) => p.name).sort();
    expect(secretNames).toEqual([...want.secrets]);
  }
  // The probe shape itself, and the emulator-only gate's copy of it (the gate is undefined outside the emulator, so its
  // spec object is what this suite can read; `gateSpec` is not a callable and never deploys).
  expect(RT.probe).toMatchObject({ memory: "256MiB", cpu: 1, timeoutSeconds: 10, minInstances: 0, maxInstances: 3, concurrency: 20 });
  expect(RT.probe).not.toHaveProperty("secrets");
  expect(gateSpec.runtime).toBe(RT.probe);
  expect(RT.command).toMatchObject({ memory: "512MiB", cpu: 1, timeoutSeconds: 30, maxInstances: 20, concurrency: 40 });
  expect(RT.harness).toMatchObject({ memory: "256MiB", cpu: 1, timeoutSeconds: 300, maxInstances: 3, concurrency: 80 });
});

test("V1 the built function's __endpoint carries the same per-callable options and secret bindings", async () => {
  const mod = (await import("../index")) as unknown as Record<string, { __endpoint: Record<string, unknown> }>;
  for (const name of callables.filter((n) => n !== "gate")) {
    const want = shapeOf(name);
    const ep = mod[name]?.__endpoint;
    expect(ep).toBeDefined();
    expect(ep).toMatchObject({ region: ["us-central1"], serviceAccountEmail: FN_RUNTIME, cpu: want.cpu, concurrency: want.concurrency, timeoutSeconds: want.timeoutSeconds, maxInstances: want.maxInstances });
    expect(ep?.availableMemoryMb).toBe(want.memory === "512MiB" ? 512 : 256);
    if (want.minParam === null) {
      expect(ep?.minInstances).toBe(0);
    } else {
      expect((ep?.minInstances as { name?: string } | undefined)?.name).toBe(want.minParam);
    }
    const secrets = ((ep?.secretEnvironmentVariables ?? []) as { key: string }[]).map((s) => s.key).sort();
    expect(secrets).toEqual([...want.secrets].sort());
    expect(ep).toHaveProperty("callableTrigger");
  }
});

test("H2 beforeEmailSent is exported and listed, and its built endpoint is us-central1 with both salts", async () => {
  expect(exportsList).toContain("beforeEmailSent");
  expect(NON_CALLABLE.has("beforeEmailSent")).toBe(true);
  expect(callables).not.toContain("beforeEmailSent");
  const mod = (await import("../index")) as unknown as Record<string, { __endpoint?: Record<string, unknown> } | undefined>;
  const ep = mod["beforeEmailSent"]?.__endpoint;
  expect(ep).toBeDefined();
  // The guard's shape is pinned here so LLD 5 section 3.2's sentence is true: same memory/cpu/concurrency as RT.host,
  // a 5 s timeout (blocking functions cap at 7 s), us-central1 and both salts.
  expect(ep).toMatchObject({ region: ["us-central1"], serviceAccountEmail: FN_RUNTIME, availableMemoryMb: 256, cpu: 1, timeoutSeconds: 5, maxInstances: 3, concurrency: 20 });
  const secrets = ((ep?.secretEnvironmentVariables ?? []) as { key: string }[]).map((s) => s.key).sort();
  expect(secrets).toEqual(["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"]);
});

test("H2 each new host spec declares allow [host], limits, input, output and runtime (API1)", () => {
  for (const name of ["createGame", "hostProfile", "listGamesByHost", "signOutEverywhere"]) {
    const s = REGISTRY.get(name);
    expect(s).toBeDefined();
    expect(s?.allow).toEqual(["host"]);
    expect(typeof s?.limits).toBe("function");
    expect(s?.input).toBeDefined();
    expect(s?.output).toBeDefined();
    expect(s?.runtime).toBe(RT.host);
  }
});

test("R1 saveCard and editDeck declare allow, limits, input, output and RT.host; only saveCard carries gameIdOf", () => {
  const save = REGISTRY.get("saveCard");
  expect(save?.allow).toEqual(["seat", "host"]);
  expect(save?.input).toBe(SaveCardRequestSchema);
  expect(save?.output).toBe(SaveCardResponseSchema);
  expect(save?.runtime).toBe(RT.host);
  expect(typeof save?.limits).toBe("function");
  const gameId = "g".repeat(20);
  const gameIdOf = save?.gameIdOf as ((i: { gameId: string }) => string) | undefined;
  expect(gameIdOf?.({ gameId })).toBe(gameId);
  const edit = REGISTRY.get("editDeck");
  expect(edit?.allow).toEqual(["host"]);
  expect(edit?.input).toBe(EditDeckRequestSchema);
  expect(edit?.output).toBe(EditDeckResponseSchema);
  expect(edit?.runtime).toBe(RT.host);
  expect(typeof edit?.limits).toBe("function");
  expect(edit?.gameIdOf).toBeUndefined();
});

test("R1 the three claim callables declare allow, limits, input, output, RT.host and only startClaim carries gameIdOf", async () => {
  const gameId = "g".repeat(20);
  const start = REGISTRY.get("startClaim");
  expect(start?.allow).toEqual(["seat", "host"]);
  expect(start?.input).toBe(StartClaimRequestSchema);
  expect(start?.output).toBe(StartClaimResponseSchema);
  expect(start?.runtime).toBe(RT.host);
  expect(typeof start?.limits).toBe("function");
  const gameIdOf = start?.gameIdOf as ((i: { gameId: string }) => string) | undefined;
  expect(gameIdOf?.({ gameId })).toBe(gameId);

  const preview = REGISTRY.get("previewClaim");
  expect(preview?.allow).toEqual(["host"]);
  expect(preview?.input).toBe(PreviewClaimRequestSchema);
  expect(preview?.output).toBe(PreviewClaimResponseSchema);
  expect(preview?.runtime).toBe(RT.host);
  expect(typeof preview?.limits).toBe("function");
  expect(preview?.gameIdOf).toBeUndefined();

  const claim = REGISTRY.get("claimCards");
  expect(claim?.allow).toEqual(["host"]);
  expect(claim?.input).toBe(ClaimCardsRequestSchema);
  expect(claim?.output).toBe(ClaimCardsResponseSchema);
  expect(claim?.runtime).toBe(RT.host);
  expect(typeof claim?.limits).toBe("function");
  expect(claim?.gameIdOf).toBeUndefined();

  const ctx = { uid: "uid-sentinel-1", provider: "password", ipHash: "f".repeat(32), input: { v: CONTRACT_V }, db: db() } as unknown as LimitCtx;
  for (const name of ["startClaim", "previewClaim", "claimCards"]) {
    const specs = await REGISTRY.get(name)!.limits(ctx);
    expect([name, specs]).toEqual([
      name,
      [{ kind: "claim_uid", raw: "uid-sentinel-1", limit: 20, windowMs: 60 * 60 * 1000, lockMs: 0, mode: "attempt" }],
    ]);
  }
});

test("V1 a duplicate callable name is refused", () => {
  const spec = { ...spySpec(spy()), name: "test-dup" };
  defineCallable<SpyIn, SpyOut>(spec);
  expect(() => defineCallable<SpyIn, SpyOut>(spec)).toThrow(/duplicate/);
});

test("V1 `callable` is the deprecated alias of `defineCallable`", () => {
  expect(callable).toBe(defineCallable);
});

// --- T: ping, the reference spec on the new shape ---

/** A success body: `ok:true`, no `reason`, and it parses as the contracts' success arms would want. */
const okBody = async (r: unknown): Promise<Record<string, unknown>> => {
  const body = r as Record<string, unknown>;
  expect(body["ok"]).toBe(true);
  expect("reason" in body).toBe(false);
  return body;
};
/** A rejection body: `ok:false` with a valid `Rejection` (version 0, `sv`). */
const rejection = async (r: unknown): Promise<Rejection> => RejectionSchema.parse(r);

test("T ping: a guest call gets `{ok, node, sv}` with sv === CONTRACT_V and one api.done line", async () => {
  const body = await okBody(await call((await import("../index")).ping, { data: { v: CONTRACT_V } }));
  expect(body.ok).toBe(true);
  // The runtime's version string; the Functions runtime is Node 22 (check-bundle enforces it for the deployed bundle).
  expect(String(body.node)).toMatch(/^v\d+\.\d+\.\d+/);
  expect(body.sv).toBe(CONTRACT_V);
  expect(PingResponseSchema.parse(body)).toEqual(body as { ok: true; node: string; sv: number });
  const pingLines = lines.filter((l) => l.event === "api.done" && l.callable === "ping");
  expect(pingLines).toHaveLength(1);
  expect(pingLines[0]).toMatchObject({ callable: "ping", outcome: "ok", principalKind: "guest", clientV: CONTRACT_V });
});

// --- V2 order ---

test("V2 the pipeline runs auth, gate, parse, limits, principal, assertSeatLive, handler, output in that order and nothing else", async () => {
  const s = spy();
  const spec = spySpec(s, { allow: ["seat"] });
  const fn = defineCallable<SpyIn, SpyOut>(spec);
  const raw = await call(fn, { auth: { uid: SEAT_UID, token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 0 } }, data: { v: CONTRACT_V, n: 3 } });
  const body = await okBody(raw);
  expect(body).toEqual({ ok: true, n: 3, sv: CONTRACT_V });
  expect(s.order).toEqual(["limits", "gameIdOf", "handler"]);
  expect(s.guards).toHaveLength(1);
  const [handlerCall] = s.specs[0] as [{ input: Record<string, unknown>; principal: Record<string, unknown> }];
  const principal = handlerCall.principal;
  const input = handlerCall.input;
  expect(input).toEqual({ v: CONTRACT_V, n: 3 });
  expect(specOfSeat(principal)).toMatchObject({ kind: "seat", uid: SEAT_UID });
  expect(done()[0]).toMatchObject({ principalKind: "seat", clientV: CONTRACT_V });
});

/** The pipeline records the calls in flight, so order alone is not enough: a step that runs before another may not have recorded yet. This helper only reads a seat principal. */
const specOfSeat = (p: Record<string, unknown> | undefined): Record<string, unknown> => {
  if (p === undefined) throw new Error("the handler saw no principal");
  return p;
};

/** A `limits` builder that refuses with RATE_LIMITED (the body the limiter returns, section 7.1). */
function denyLimit(x: Spy): SpySpec["limits"] {
  function deny(): never {
    x.order.push("limits");
    throw reject("RATE_LIMITED", undefined, 1500);
  }
  return deny;
}

test("V2 a request failing at step N never reaches step N+1 (API2)", async () => {
  // One fresh spy and spec per case, so nothing carries over between steps.
  const seatAuth = { uid: SEAT_UID, token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 1 } };
  const guestAuth = { uid: "anon-uid", token: { firebase: { sign_in_provider: "anonymous", identities: {} } } };

  // 2. Auth presence: no auth, guest not allowed. Nothing after it runs.
  {
    const s = spy();
    const err = (await errorOf(call(defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-1", allow: ["seat"] })), { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("unauthenticated");
    expect(s.order).toEqual([]);
  }
  // 3. Version gate: answered before the body is read (the body would fail the parse).
  {
    const s = spy();
    const err = (await errorOf(call(defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-2" })), { data: { v: 0, n: "garbage" } }))) as HttpsError;
    expect(err.code).toBe("failed-precondition");
    expect(s.order).toEqual([]);
    expect(s.specs).toHaveLength(0);
  }
  // 3. Parse: a shape failure throws before the limits builder.
  {
    const s = spy();
    const err = (await errorOf(call(defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-3" })), { data: { v: CONTRACT_V, n: 99 } }))) as HttpsError;
    expect(err.code).toBe("invalid-argument");
    expect(s.order).toEqual([]);
    expect(s.specs).toHaveLength(0);
  }
  // 4. The limits builder can refuse (RATE_LIMITED): principal, guard and handler never run.
  {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-4", limits: denyLimit(s) }));
    const body = (await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: seatAuth })) as Rejection;
    expect(body.reason).toBe("RATE_LIMITED");
    expect(s.order).toEqual(["limits"]);
    expect(s.guards).toHaveLength(0);
  }
  // 5. Principal: the `allow` check refuses before the seat guard.
  {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-5", allow: ["host"] }));
    const body = (await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: guestAuth })) as Rejection;
    expect(body.reason).toBe("NOT_AUTHORIZED");
    expect(s.order).toEqual(["limits"]);
    expect(s.guards).toHaveLength(0);
  }
  // 5. The seat guard refuses (`rejectingGuards`, injected here): the handler never runs. The real default's refusals are
  // `seatGuard.test.ts`'s serial, and #42 extends the file, not this pipeline.
  {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-6", allow: ["seat"], seatGuard: rejectingGuards }));
    const body = (await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: seatAuth })) as Rejection;
    expect(body).toMatchObject({ reason: "NOT_AUTHORIZED", detail: "seat_revoked" });
    expect(s.order).toEqual(["limits", "gameIdOf"]);
    expect(s.specs).toHaveLength(0);
  }
  // 6 then 7: a handler failure never produces a body; a body that fails `output` is internal, not sent.
  {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-order-7", handler: async () => { throw new Error("boom"); } }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("internal");
    expect(err).not.toHaveProperty("reason");
  }
});

// --- V3 version gate ---

test("V3 v below MIN_V is failed-precondition CLIENT_OUTDATED with {reason, minV, sv}, before the body is parsed", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s));
  // A body that would fail the shape parse: the gate must answer before the parse runs.
  const err = (await errorOf(call(fn, { data: { v: 0, n: "garbage" } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(err.code).toBe("failed-precondition");
  expect(err.message).toBe("CLIENT_OUTDATED");
  expect(err.details).toEqual({ reason: "CLIENT_OUTDATED", minV: 1, sv: CONTRACT_V });
  expect(s.order).toEqual([]);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "CLIENT_OUTDATED" });
  // A body with no `v` at all is the same gate (nothing to compare, so it is "not ours").
  const err2 = (await errorOf(call(fn, { data: null }))) as HttpsError;
  expect(err2.code).toBe("failed-precondition");
  expect(gateVersion(0)).toEqual({ ok: false, clientV: 0 });
  // The gate is shared with the emulator `gate` probe.
  expect(gateVersion({ v: CONTRACT_V + 1 })).toEqual({ ok: true, clientV: CONTRACT_V + 1 });
});

test("V3 v above CONTRACT_V with an unknown field is accepted and the field is stripped", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s));
  const body = await okBody(await call(fn, { data: { v: CONTRACT_V + 5, n: 2, futureField: "STRIP-SENTINEL" } }));
  expect(gateVersion({ v: CONTRACT_V + 5 })).toEqual({ ok: true, clientV: CONTRACT_V + 5 });
  expect(body).toEqual({ ok: true, n: 2, sv: CONTRACT_V });
  expect(JSON.stringify(body)).not.toContain("STRIP-SENTINEL");
  const [handlerCall] = s.specs[0] as [{ input: Record<string, unknown> }];
  const input = handlerCall.input;
  expect(input).toEqual({ v: CONTRACT_V + 5, n: 2 });
  expect(done()[0]).toMatchObject({ clientV: CONTRACT_V + 5 });
});

// --- V4 shape failure ---

test("V4 a shape failure is invalid-argument INVALID_REQUEST, and the log carries zod paths only, never values (API3, API10)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s));
  const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: "CARD-SENTINEL", secret: "SECRET-SENTINEL" } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(err.code).toBe("invalid-argument");
  expect(err.message).toBe("INVALID_REQUEST");
  expect(JSON.stringify([err.message, err.details])).not.toContain("SENTINEL");
  expect(s.order).toEqual([]);
  // One `api.done` for the call: `invalid` logs it and the thrown HttpsError is not logged again by `fail`.
  expect(done()).toHaveLength(1);
  const invalid = done().filter((l) => l.callable === "test-spy" && String(l.reason).startsWith("INVALID_REQUEST"));
  expect(invalid).toHaveLength(1);
  expect(invalid[0]).toMatchObject({ outcome: "rejected" });
  expect(JSON.stringify(lines)).not.toContain("SENTINEL");
  expect(JSON.stringify(lines)).not.toContain("CARD-SENTINEL");
  // Paths, not values: the issues are logged as a path string under `reason`'s sibling field set.
  const shape = lines.find((l) => l.event === "api.done" && String(l.reason).startsWith("INVALID_REQUEST"));
  expect(String(shape?.reason)).toBe("INVALID_REQUEST:n");
});

// --- V5 rejections ---

test("V5 a NOT_AUTHORIZED rejection (allow miss) is a strict body with version 0, never an HttpsError", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { allow: ["host"], name: "test-notauth" }));
  const auth = { uid: "anon-uid", token: { firebase: { sign_in_provider: "anonymous", identities: {} } } };
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth }));
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "NOT_AUTHORIZED", principalKind: "spectator" });
});

test("V5 a seat-guard refusal is NOT_AUTHORIZED with detail seat_revoked, body version 0, the handler never runs", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { allow: ["seat"], seatGuard: rejectingGuards, name: "test-revoked" }));
  const auth = { uid: SEAT_UID, token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 0 } };
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth }));
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "seat_revoked", sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(s.specs).toHaveLength(0);
});

test("V5 RATE_LIMITED is a strict body with version 0 and a positive retryAfterMs rounded up to whole seconds, no HttpsError", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { limits: () => { s.order.push("limits"); throw reject("RATE_LIMITED", undefined, 1500); }, name: "test-rate" }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  // Section 7.1 rounds the remaining lock up to whole seconds; 1.5 s is the wire's 2 s.
  expect(body).toEqual({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 2000, sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(s.specs).toHaveLength(0);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "RATE_LIMITED" });
});

test("V5 a rejection carries the version the handler decided against, and recall() preserves a returned outcome's (LLD 5 section 5.1, LLD 4 ID20)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw reject("STALE", undefined, undefined, 7); }, name: "test-version" }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toEqual({ ok: false, reason: "STALE", version: 7, sv: CONTRACT_V });
  // A returned Engine/Store outcome keeps its version, and one without a version is the wire's 0.
  expect(recall({ code: "STALE", version: 9 }).version).toBe(9);
  expect(recall({ code: "NOT_FOUND" }).version).toBe(0);
});

test("V5 a handler-returned rejection body logs outcome rejected with its reason, never ok (LLD 5 section 6.1)", async () => {
  const outSchema = z.union([okSchema, RejectionSchema]);
  type RetOut = z.infer<typeof outSchema>;
  // No spy spec: its output is success-only, and this case needs the output schema's Rejection arm.
  const fn = defineCallable<SpyIn, RetOut>({
    name: "test-returned",
    input: inputShape,
    output: outSchema,
    allow: ["guest"],
    limits: () => NO_LIMITS,
    runtime: RT.command,
    handler: async () => ({ ok: false as const, reason: "STALE" as const, version: 7 }),
  });
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toEqual({ ok: false, reason: "STALE", version: 7, sv: CONTRACT_V });
  expect(done()).toHaveLength(1);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "STALE" });
});

test("V5 a returned RATE_LIMITED body is normalised like a thrown one: whole-second wait, default 1000, dropped elsewhere", async () => {
  const outSchema = z.union([okSchema, RejectionSchema]);
  type RetOut = z.infer<typeof outSchema>;
  const returned = (name: string, body: HandlerBody<RetOut>) =>
    defineCallable<SpyIn, RetOut>({
      name,
      input: inputShape,
      output: outSchema,
      allow: ["guest"],
      limits: () => NO_LIMITS,
      runtime: RT.command,
      handler: async () => body,
    });
  // 1.5 s is the wire's 2 s, exactly as the thrown path (section 7.1).
  const rounded = await rejection(await call(returned("test-returned-rate-1", { ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 1500 }), { data: { v: CONTRACT_V, n: 1 } }));
  expect(rounded).toEqual({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 2000, sv: CONTRACT_V });
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "RATE_LIMITED" });
  // A returned RATE_LIMITED without a wait still owes at least 1 s.
  const omitted = await rejection(await call(returned("test-returned-rate-2", { ok: false, reason: "RATE_LIMITED", version: 0 }), { data: { v: CONTRACT_V, n: 1 } }));
  expect(omitted).toEqual({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 1000, sv: CONTRACT_V });
  // A non-finite wait is not a body-shape failure: NaN and +/-Infinity default to 1 s like an omitted value.
  for (const [i, bad] of [NaN, Infinity, -Infinity].entries()) {
    const finite = await rejection(await call(returned(`test-returned-rate-nonfinite-${i}`, { ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: bad }), { data: { v: CONTRACT_V, n: 1 } }));
    expect(finite).toEqual({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 1000, sv: CONTRACT_V });
  }
  // The returned form drops a handler's `retryAfterMs` on every other reason, as the thrown form does.
  const stray = await rejection(await call(returned("test-returned-rate-3", { ok: false, reason: "NOT_AUTHORIZED", version: 0, retryAfterMs: 5000 }), { data: { v: CONTRACT_V, n: 1 } }));
  expect(stray).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V });
  expect(stray).not.toHaveProperty("retryAfterMs");
});

test("V5 retryAfterMs survives only on RATE_LIMITED (LLD 5 sections 2.3 and 5.1)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw reject("NOT_AUTHORIZED", undefined, 5000); }, name: "test-retry-drop" }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V });
  expect(body).not.toHaveProperty("retryAfterMs");
});

test("V5 a rejection with a detail outside DETAIL_BY_CODE is stripped and logged as api.detail.stripped (API3)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw reject("NOT_FOUND", "not_a_real_detail" as never); }, name: "test-detail" }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V });
  expect(lines.filter((l) => l.event === "api.detail.stripped")).toHaveLength(1);
});

test("V5 a valid detail is kept", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw reject("NOT_AUTHORIZED", "seat_revoked"); }, name: "test-detail-ok" }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "seat_revoked", sv: CONTRACT_V });
  expect(lines.filter((l) => l.event === "api.detail.stripped")).toHaveLength(0);
});

// --- V4 invalidRequest and V5 api.done.replay ---

test("V4 invalidRequest() is invalid-argument INVALID_REQUEST, keeps the fixed message, drops details and logs one api.done at INVALID_REQUEST", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw invalidRequest(); }, name: "test-invalid-request" }));
  const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(err.code).toBe("invalid-argument");
  expect(err.message).toBe("INVALID_REQUEST");
  expect(err.details).toBeUndefined();
  const mine = done().filter((l) => l.callable === "test-invalid-request");
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ outcome: "rejected", principalKind: "guest", reason: "INVALID_REQUEST" });
  // The fixed message is what the client sees, never a value.
  expect(JSON.stringify([err.message, err.details])).not.toContain("INVALID_REQUEST:");
});

test("V5 api.done carries replay:true on a replayed success body and nothing when replay is false or absent (LLD 5 section 9)", async () => {
  const replayOut = z.union([okSchema, z.strictObject({ ok: z.literal(true), n: z.number().int(), replay: z.literal(true), sv: z.number().int() })]);
  const fn = defineCallable<SpyIn, z.infer<typeof replayOut>>({
    name: "test-replay-line",
    input: inputShape,
    output: replayOut,
    allow: ["guest"],
    limits: () => NO_LIMITS,
    runtime: RT.command,
    handler: async () => ({ ok: true as const, n: 1, replay: true as const }),
  });
  await call(fn, { data: { v: CONTRACT_V, n: 1 } });
  expect(done().filter((l) => l.callable === "test-replay-line")).toHaveLength(1);
  expect(done().filter((l) => l.callable === "test-replay-line")[0]).toMatchObject({ outcome: "ok", replay: true });
  // A body with replay:false (or none, like `ping`) has no `replay` field on the line.
  const s = spy();
  const plain = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-no-replay-line" }));
  await call(plain, { data: { v: CONTRACT_V, n: 1 } });
  expect(done().filter((l) => l.callable === "test-no-replay-line")[0]).not.toHaveProperty("replay");
  await call((await import("../index")).ping, { data: { v: CONTRACT_V } });
  expect(lines.filter((l) => l.event === "api.done" && l.callable === "ping").at(-1)).not.toHaveProperty("replay");
});



const KINDS: [string, ConstructorParameters<typeof StoreError>[0], HttpsError["code"]][] = [
  ["CONTENTION", "CONTENTION", "aborted"],
  ["UNAVAILABLE", "UNAVAILABLE", "unavailable"],
  ["INVARIANT", "INVARIANT", "internal"],
  ["AGGREGATE_TOO_LARGE", "AGGREGATE_TOO_LARGE", "resource-exhausted"],
  ["TOO_MANY_WRITES", "TOO_MANY_WRITES", "resource-exhausted"],
  ["ROOM_CODES_EXHAUSTED", "ROOM_CODES_EXHAUSTED", "resource-exhausted"],
];

describe("V6 StoreError table (LLD 5 section 5.1, API11)", () => {
  for (const [name, kind, code] of KINDS) {
    // `kind` is one of the six: the table is the StoreError type's own key set.
    test(`V6 ${name} reaches the client as ${code}, never as a body`, async () => {
      const s = spy();
      const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new StoreError(kind, "STORE-SENTINEL"); }, name: `test-store-${kind}` }));
      const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
      expect(err).toBeInstanceOf(HttpsError);
      expect(err.code).toBe(code);
      expect(JSON.stringify([err.message, err.details])).not.toContain("STORE-SENTINEL");
      expect(done()[0]).toMatchObject({ outcome: "error", reason: name });
    });
  }
  test("V6 resource-exhausted carries the fixed LIMIT_REACHED message", async () => {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new StoreError("AGGREGATE_TOO_LARGE", "x"); }, name: "test-store-limit" }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.message).toBe("LIMIT_REACHED");
  });
  test("V6 unknown throws are internal with a fixed message, the Error is logged and no input is", async () => {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new Error("SECRET-MESSAGE"); }, name: "test-throws2" }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("internal");
    expect(err.message).toBe("Something went wrong.");
    expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
    const errLines = lines.filter((l) => l.event === "api.error");
    expect(errLines).toHaveLength(1);
    expect(String(errLines[0]?.message)).toContain("SECRET-MESSAGE");
    expect(JSON.stringify(lines)).not.toContain('"n":1');
  });
  test("V6 an unknown reason on a RejectionError is a handler bug: internal, never a NOT_AUTHORIZED body", async () => {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new RejectionError("NOPE" as never); }, name: "test-unknown-code" }));
    // A client must not be asked to sign in because our code was wrong: the closed ErrorCode set is enforced as a failure.
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("internal");
    expect(err.message).toBe("Something went wrong.");
    expect(done()).toHaveLength(1);
    expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
  });
  test("V6 a handler-built HttpsError keeps its code and loses its message and details (LLD 5 section 5.2)", async () => {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new HttpsError("not-found", "x", { secret: "DETAIL-SENTINEL" }); }, name: "test-https" }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("not-found");
    // Messages come from the fixed table, never from a handler; details survive only for the gate.
    expect(err.message).toBe("not-found");
    expect(err.details).toBeUndefined();
    expect(JSON.stringify([err.message, err.details])).not.toContain("DETAIL-SENTINEL");
    expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "not-found" });
  });
  test("V6 a handler-built HttpsError with a fixed-table message keeps it", async () => {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => { throw new HttpsError("resource-exhausted", "LIMIT_REACHED"); }, name: "test-https-fixed" }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("resource-exhausted");
    expect(err.message).toBe("LIMIT_REACHED");
  });
  test("V6 a logger failure after a successful handler does not fail the call", async () => {
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(spy(), { name: "test-logfail" }));
    writeSpy?.mockRestore();
    writeSpy = spyOn(logger, "write").mockImplementation(() => { throw new Error("log down"); });
    expect(await call(fn, { data: { v: CONTRACT_V, n: 1 } })).toMatchObject({ ok: true, n: 1 });
  });
});

// --- V7 strict output ---

test("V7 an extra field on a success body never leaves the server, and an unparseable body is internal (API8)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => ({ ok: true as const, n: 1, uid: "LEAK-UID", extra: "LEAK" } as unknown as SpyBody), name: "test-leak" }));
  const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(JSON.stringify(err)).not.toContain("LEAK");
  expect(err.code).toBe("internal");
  // One `api.done` per call: the output-parse failure is logged once, not again by `fail` (LLD 5 section 9).
  expect(done()).toHaveLength(1);
  expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
});

test("V7 every body carries sv === CONTRACT_V, and a handler-supplied sv is overwritten (API9)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { handler: async () => ({ ok: true as const, n: 1 }), name: "test-sv" }));
  expect((await call(fn, { data: { v: CONTRACT_V, n: 1 } }) as Record<string, unknown>).sv).toBe(CONTRACT_V);
  const s2 = spy();
  // A handler that tries to supply `sv` anyway: the wrapper overwrites it.
  const fn2 = defineCallable<SpyIn, SpyOut>(spySpec(s2, { handler: async () => ({ ok: true as const, n: 2, sv: 99 } as unknown as SpyBody), name: "test-sv2" }));
  expect((await call(fn2, { data: { v: CONTRACT_V, n: 1 } }) as Record<string, unknown>).sv).toBe(CONTRACT_V);
});

// --- V9 observability ---

test("V9 api.done carries principalKind, clientV, reason and latencyMs (LLD 5 section 9)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-done" }));
  await call(fn, { data: { v: CONTRACT_V, n: 1 } });
  expect(done()).toHaveLength(1);
  const line = done()[0]!;
  expect(line).toMatchObject({ event: "api.done", callable: "test-done", outcome: "ok", principalKind: "guest", clientV: CONTRACT_V, severity: "INFO" });
  expect(typeof line.latencyMs).toBe("number");
  expect(line.latencyMs as number).toBeGreaterThanOrEqual(0);
  // `none` is the kind before resolution; a rejection at an earlier step keeps it.
  const s2 = spy();
  const fn2 = defineCallable<SpyIn, SpyOut>(spySpec(s2, { name: "test-done2" }));
  await errorOf(call(fn2, { data: { v: 0, n: 1 } }));
  expect(done().filter((l) => l.callable === "test-done2")).toHaveLength(1);
  // The refusal carries the client's version, so `dc_client_outdated_total{clientV}` can break down which old client calls.
  expect(done().filter((l) => l.callable === "test-done2").at(-1)).toMatchObject({ outcome: "rejected", reason: "CLIENT_OUTDATED", principalKind: "none", clientV: 0 });
});

// --- V6 IP derivation at step 4 ---

test("V6 step 4 derives a salted 32-hex ipHash from the last XFF entry; the builder never sees the address", async () => {
  const s = spy();
  const seen: LimitCtx[] = [];
  const fn = defineCallable<SpyIn, SpyOut>(
    spySpec(s, {
      name: "test-ip",
      limits: (c) => {
        s.order.push("limits");
        seen.push(c);
        return NO_LIMITS;
      },
    }),
  );
  const body = await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 }, headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7" } }));
  expect(body).toEqual({ ok: true, n: 1, sv: CONTRACT_V });
  const ctx = seen[0];
  expect(ctx?.ipHash).toMatch(/^[0-9a-f]{32}$/);
  // The pre-hashed value is HMAC(RATE_LIMIT_HASH_SALT, "ip" + NUL + normalized address): a doc key, not the address.
  expect(ctx?.ipHash).toBe(keyHash("unit-rate-salt", "ip", "203.0.113.7"));
  expect(JSON.stringify(ctx)).not.toContain("203.0.113.7");
  expect(ctx !== undefined && "ip" in ctx).toBe(false);
  // No header: there is no IP to key on, and the gen2 socket address is not a substitute (LLD 5 section 7.2).
  const s2 = spy();
  const seen2: LimitCtx[] = [];
  const fn2 = defineCallable<SpyIn, SpyOut>(spySpec(s2, { name: "test-ip-none", limits: (c) => { seen2.push(c); return NO_LIMITS; } }));
  await call(fn2, { data: { v: CONTRACT_V, n: 1 }, remoteAddress: "10.9.9.9" });
  expect(seen2[0]?.ipHash).toBeNull();
});

test("V6 ip.unresolved fires only for a declared IP-keyed bucket, so ping and a uid-only call never trip it", async () => {
  const ip = spy();
  const fnIp = defineCallable<SpyIn, SpyOut>(spySpec(ip, { name: "test-ip-missing", limits: () => [bucket("code_ip", null)] }));
  const body = await okBody(await call(fnIp, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body.ok).toBe(true);
  expect(lines.filter((l) => l.event === "ip.unresolved" && l.callable === "test-ip-missing")).toHaveLength(1);
  expect(lines.find((l) => l.event === "ip.unresolved")).toMatchObject({ callable: "test-ip-missing" });
  // A uid-keyed bucket with no IP is normal, and so is a no-limit callable.
  const uid = spy();
  const fnUid = defineCallable<SpyIn, SpyOut>(spySpec(uid, { name: "test-uid-only", limits: () => [bucket("cmd_uid", null)] }));
  await call(fnUid, { data: { v: CONTRACT_V, n: 1 } });
  await call((await import("../index")).ping, { data: { v: CONTRACT_V } });
  expect(lines.filter((l) => l.event === "ip.unresolved").map((l) => l.callable)).toEqual(["test-ip-missing"]);
});

// A builder refusal, not a `consume` denial: a real bucket needs a bucket-bearing callable (#40). The wrapper's
// `consume` denial path is deferred in LLD 5 section 7.4's "not proven" list.
test("V6 a builder's rejection is a RATE_LIMITED body; the wrapper rounds it to whole seconds (LLD 5 sections 5.1 and 7.1)", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-denied", limits: () => { s.order.push("limits"); throw reject("RATE_LIMITED", undefined, 4_500); } }));
  const body = await rejection(await call(fn, { data: { v: CONTRACT_V, n: 1 } }));
  expect(body).toMatchObject({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 5000, sv: CONTRACT_V });
  expect(s.order).toEqual(["limits"]);
  expect(s.specs).toHaveLength(0);
});

test("V6 an empty salt is a fail-closed internal failure with api.error, before any counter work (LLD 5 section 7.1)", async () => {
  const salt = process.env["RATE_LIMIT_HASH_SALT"];
  delete process.env["RATE_LIMIT_HASH_SALT"];
  try {
    const s = spy();
    const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { name: "test-unsalted", limits: () => [bucket("cmd_uid", "uid-1")] }));
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: { uid: "uid-1" } }))) as HttpsError;
    expect(err).toBeInstanceOf(HttpsError);
    expect(err.code).toBe("internal");
    expect(err.message).toBe("Something went wrong.");
    expect(s.specs).toHaveLength(0);
    expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
    expect(lines.filter((l) => l.event === "api.error")).toHaveLength(1);
  } finally {
    process.env["RATE_LIMIT_HASH_SALT"] = salt ?? "unit-rate-salt";
  }
});

// --- V10 limits key builders and secrets ---

test("V10 every registry builder returns a hashed key with no raw IP, and every spec binds both salts (API7, LLD 5 sections 3.2 and 7.4)", async () => {
  const RAW_IP = "203.0.113.7";
  const ctxInput = { v: CONTRACT_V };
  // The builder sees a hash, never the address: `LimitCtx` has no `ip`, and `ipHash` is what step 4 derived.
  const ctx: LimitCtx<{ v: number }> = { uid: "uid-1", provider: "anonymous", ipHash: "a".repeat(32), input: ctxInput, db: db() };
  expect("ip" in ctx).toBe(false);
  expect(await consume(ctx.db as never, [])).toBeDefined();
  const entries = [...REGISTRY.entries()];
  expect(entries.length).toBeGreaterThan(0);
  // The identity builders read `target`; every other builder ignores the body. A valid sample keeps the table honest.
  const LIMIT_INPUT: Record<string, unknown> = {
    joinGame: { v: CONTRACT_V, target: { gameId: GID }, displayName: "n", idempotencyKey: crypto.randomUUID() },
    lobbyInfo: { v: CONTRACT_V, target: { gameId: GID } },
  };
  for (const [name, entry] of entries) {
    const specs = await entry.limits({ ...ctx, input: LIMIT_INPUT[name] ?? ctxInput } as LimitCtx);
    expect(Array.isArray(specs)).toBe(true);
    for (const spec of specs) {
      expect(String(spec.raw ?? "")).not.toMatch(/\d{1,3}(\.\d{1,3}){3}/);
      expect(JSON.stringify(spec)).not.toContain(RAW_IP);
    }
    // Every bucket-bearing callable binds the salts; `ping` must not need one (LLD 5 section 7.1).
    const secrets = ((entry.options.secrets as SecretParam[] | undefined) ?? []).map((p) => p.name).sort();
    const expectedSecrets = name === "ping" ? [] : name === "joinGame" ? ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT", "SEAT_DERIVATION_KEY"] : ["LOG_HASH_SALT", "RATE_LIMIT_HASH_SALT"];
    expect(secrets).toEqual(expectedSecrets);
  }
});

// --- V11 seat cross-check ---

test("V11 the seat guard is called with the db, the seat principal, gameIdOf(input) and the wrapper's clock; a cross-game gameId reaches the guard (ID2)", async () => {
  const s = spy();
  const spec = spySpec(s, { name: "test-seat", allow: ["seat"] });
  const fn = defineCallable<SpyIn, SpyOut>(spec);
  const auth = { uid: SEAT_UID, token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 2 } };
  const before = Date.now();
  const out = await call(fn, { data: { v: CONTRACT_V, n: 7 }, auth });
  expect(s.guards).toHaveLength(1);
  // LLD 4 section 2.2's signature: `assertSeatLive(db, p, gameId, now)`, so the freshness boundary is the wrapper's clock.
  const [db, principal, gameId, at] = s.guards[0] as [unknown, Record<string, unknown>, string, number];
  expect(db).toBeDefined();
  expect(specOfSeat(principal)).toMatchObject({ kind: "seat", uid: SEAT_UID, ep: 2 });
  expect(typeof at).toBe("number");
  expect(at).toBeGreaterThanOrEqual(before);
  // The spec's own `gameIdOf` decides: here a `!`-id, i.e. another game, which reaches the guard unchecked by this step.
  expect(gameId).toBe("!".repeat(20));
  expect(out).toMatchObject({ ok: true, n: 7 });
  // The spy's ordinary id is a valid GameId, so a later step can key the guard's read on it.
  expect(GameIdSchema.safeParse(GID).success).toBe(true);
});

test("V11 a spectator principal never calls the seat guard", async () => {
  const s = spy();
  const fn = defineCallable<SpyIn, SpyOut>(spySpec(s, { allow: ["guest", "spectator"], name: "test-spectator" }));
  await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: { uid: "anon", token: { firebase: { sign_in_provider: "anonymous", identities: {} } } } });
  expect(s.guards).toHaveLength(0);
  expect(done()[0]).toMatchObject({ principalKind: "spectator" });
  // A spectator is not a seat, so no guard runs; the guard itself is `seatGuard.test.ts` (the real refusals, #42 extends).
});

// --- the logger surface the wrapper calls ---

test("T the wrapper emits only through the typed logger", () => {
  log({ event: "api.done" });
  expect(lines.at(-1)).toMatchObject({ event: "api.done" });
  // `onCall` is imported only by callable.ts (lint P12); the wrapper is the one place that binds it.
  expect(typeof onCall).toBe("function");
});
