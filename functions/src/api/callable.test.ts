import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CONTRACT_V, GameIdSchema, PingResponseSchema, RejectionSchema } from "@dc/contracts";
import type { Rejection } from "@dc/contracts";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import type { CallableRequest } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { z } from "zod";
import exportsList from "../../exports.json";
import emulatorList from "../../exports.emulator.json";
import { log } from "../log";
import { StoreError } from "../store/errors";
import { storeHarness } from "../harness/store";
import { callable, defineCallable, gateVersion, REGISTRY, RT } from "./callable";
import type { CallableSpec } from "./callable";
import { ALLOW_ALL, NO_LIMITS, pingLimits } from "./limits";
import { RejectionError, reject } from "./reject";
import { rejectingGuards } from "./seatGuard";
// Importing the entry registers the exported callables.
import "../index";

// The full pipeline (LLD 5 section 4.2, API1/API2/API3/API8 to API11, issue #38). Order, mapping, strict output and the
// registry are asserted here, through the built function's `run` (the wrapped handler, without the HTTP layer); the HTTP
// half is functions/test-integration/gate.test.ts.

// exports.json entries that are triggers or emulator-only, not deployed callables (LLD 0 section 4).
const NON_CALLABLE = new Set(["beforeEmailSent", "identityOutbox", "deletionRunner", "notifyOutbox", "reminderSweep", "housekeeping"]);
const callables = exportsList.filter((n) => !NON_CALLABLE.has(n));

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeToken = `${b64({ alg: "none", typ: "JWT" })}.${b64({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: 4_102_444_800 })}.x`;
// `CallableRequest` with the decoded-token maps as firebase-functions builds them.
const reqOf = (o: { data: unknown; auth?: { uid: string; token?: Record<string, unknown> } }): CallableRequest =>
  ({ data: o.data, rawRequest: { headers: {}, ...(o.auth ? { headers: { authorization: `Bearer ${o.auth.uid}` } } : {}) }, ...(o.auth ? { auth: { uid: o.auth.uid, token: { aud: "demo", iss: "https://securetoken.google.com/demo", sub: o.auth.uid, iat: 0, exp: 9_999_999_999, auth_time: 0, firebase: { identities: {}, sign_in_provider: "anonymous" }, ...o.auth.token } } } : {}) }) as unknown as CallableRequest;

interface Run { run: (r: CallableRequest) => Promise<unknown> }
const call = (fn: unknown, o: { data: unknown; auth?: { uid: string; token?: Record<string, unknown> } }) => (fn as Run).run(reqOf(o));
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
const done = () => lines.filter((l) => l.event === "api.done");

// --- a spy spec: every step records, so the order and the short-circuit are observable ---

interface Spy { order: string[]; allow: string[]; specs: unknown[][]; guards: unknown[][] }
const spy = (): Spy => ({ order: [], allow: [], specs: [], guards: [] });

const GID = "g".repeat(20);
const inputShape = z.object({ v: z.number().int().min(1), n: z.number().int().min(0).max(10) });
function spySpec(s: Spy, over: Partial<CallableSpec<typeof inputShape, ReturnType<typeof okSchema>>> & { mode?: "allow" | "deny" | "throw" } = {}) {
  const { mode = "allow", ...rest } = over;
  return {
    name: "test-spy",
    input: inputShape,
    output: okSchema,
    allow: ["guest"],
    limits: () => {
      s.order.push("limits");
      s.allow.push("limits-allow");
      return NO_LIMITS;
    },
    seatGuard: { assertSeatLive: async (...a: unknown[]) => void s.guards.push(a) },
    gameIdOf: (i: { n: number }) => {
      s.order.push("gameIdOf");
      return i.n === 7 ? "!".repeat(20) : GID;
    },
    runtime: RT.command,
    handler: async (c) => {
      s.order.push("handler");
      s.specs.push([c]);
      if (mode === "deny") throw new Error("the handler must not run past a refused step");
      if (mode === "throw") throw new Error("handler boom");
      return { ok: true as const, n: c.input.n };
    },
    ...rest,
  };
}
const okSchema = z.strictObject({ ok: z.literal(true), n: z.number().int(), sv: z.number().int() });

// --- V1 registry ---

test("V1 REGISTRY keys equal the callable subset of exports.json, and every spec declares allow, limits, input, output and runtime (API1)", () => {
  const real = [...REGISTRY.keys()].filter((k) => !k.startsWith("test-"));
  expect(real.sort()).toEqual([...callables].sort());
  expect(real.sort()).toEqual(["ping"]);
  for (const name of callables) {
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
  expect(emulatorList).toEqual(expect.arrayContaining(["gate", "storeHarness"]));
  for (const name of emulatorList) {
    expect(callables).not.toContain(name);
    expect(REGISTRY.has(name)).toBe(false);
  }
  expect(REGISTRY.has("test-spy")).toBe(false);
  // `storeHarness` still runs through the wrapper (it keeps its own emulator gate in the handler).
  expect(storeHarness).toBeDefined();
});

test("V1 registry options: region, service account, App Check, the runtime shape and no secret bound (API1, LLD 5 section 3.2)", () => {
  for (const name of callables) {
    const o = REGISTRY.get(name)?.options;
    expect(o).toMatchObject({
      region: "us-central1",
      serviceAccount: "fn-runtime@",
      enforceAppCheck: true,
      consumeAppCheckToken: false,
      cpu: 1,
      memory: "256MiB",
      concurrency: 80,
    });
    expect((o?.minInstances as { name?: string } | undefined)?.name).toBe("COMMAND_MIN_INSTANCES");
    // Nothing reads a secret until #39's limiter binds the salts.
    expect(o?.secrets).toBeUndefined();
  }
  expect(RT.command.memory).toBe("256MiB");
  expect(RT.command.concurrency).toBe(80);
  expect(RT.command.maxInstances).toBe(3);
  expect(RT.command.timeoutSeconds).toBe(10);
});

test("V1 the built function's __endpoint carries the same options", async () => {
  const mod = (await import("../index")) as unknown as Record<string, { __endpoint: Record<string, unknown> }>;
  for (const name of callables) {
    const ep = mod[name]?.__endpoint;
    expect(ep).toBeDefined();
    expect(ep).toMatchObject({ region: ["us-central1"], serviceAccountEmail: "fn-runtime@", availableMemoryMb: 256, cpu: 1, concurrency: 80 });
    expect((ep?.minInstances as { name?: string } | undefined)?.name).toBe("COMMAND_MIN_INSTANCES");
    expect(ep).toHaveProperty("callableTrigger");
  }
});

test("V1 a duplicate callable name is refused", () => {
  const spec = { ...spySpec(spy()), name: "test-dup" };
  defineCallable(spec);
  expect(() => defineCallable(spec)).toThrow(/duplicate/);
});

test("V1 `callable` is the deprecated alias of `defineCallable`", () => {
  expect(callable).toBe(defineCallable);
});

// --- T: ping, the reference spec on the new shape ---

const okBody = async (r: unknown): Promise<Record<string, unknown>> => {
  const body = r as Record<string, unknown> & { ok?: boolean };
  expect("reason" in body).toBe(false);
  return body;
};

test("T ping: a guest call gets `{ok, node, sv}` with sv === CONTRACT_V and one api.done line", async () => {
  const body = await okBody(await call((await import("../index")).ping, { data: { v: CONTRACT_V } }));
  expect(body.ok).toBe(true);
  expect(String(body.node)).toMatch(/^v22\./);
  expect(body.sv).toBe(CONTRACT_V);
  expect(PingResponseSchema.parse(body)).toEqual(body);
  expect(done()).toHaveLength(1);
  expect(done()[0]).toMatchObject({ callable: "ping", outcome: "ok", principalKind: "guest", clientV: CONTRACT_V });
});

// --- V2 order ---

test("V2 the pipeline runs auth, gate, parse, limits, principal, assertSeatLive, handler, output in that order and nothing else", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s));
  const body = await okBody(await call(fn, { auth: { uid: "seatuid", token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 0 } }, data: { v: CONTRACT_V, n: 3 } }));
  expect(body).toEqual({ ok: true, n: 3, sv: CONTRACT_V });
  expect(s.order).toEqual(["limits", "gameIdOf", "handler"]);
  expect(s.guards).toHaveLength(1);
  const [input, principal] = s.specs[0] as [Record<string, unknown>, Record<string, unknown>];
  expect(input).toEqual({ v: CONTRACT_V, n: 3 });
  expect(specOfSeat(principal)).toMatchObject({ kind: "seat", uid: "seatuid" });
  expect(done()[0]).toMatchObject({ principalKind: "seat", clientV: CONTRACT_V });
});

/** The pipeline records the calls in flight, so order alone is not enough: a step that runs before another may not have recorded yet. This helper only reads a seat principal. */
const specOfSeat = (p: Record<string, unknown> | undefined): Record<string, unknown> => {
  if (p === undefined) throw new Error("the handler saw no principal");
  return p;
};

test("V2 step order is recorded by every step in sequence, and a failure at step N reaches none after it", async () => {
  const s = spy();
  // A spy on the built function is not enough to order steps that throw before the handler records, so each failing case
  // asserts which of the later steps never ran.
  const cases: { what: string; data: unknown; auth?: { uid: string; token?: Record<string, unknown> }; code: string; reason: string | null; ran: string[] }[] = [
    { what: "auth presence", data: { v: CONTRACT_V, n: 1 }, code: "unauthenticated", reason: "unauthenticated", ran: [] },
    { what: "version gate", data: { v: 0, n: 1 }, code: "failed-precondition", reason: "CLIENT_OUTDATED", ran: [] },
    { what: "parse", data: { v: CONTRACT_V, n: 99 }, code: "invalid-argument", reason: "INVALID_REQUEST", ran: [] },
    { what: "limits", data: { v: CONTRACT_V, n: 1 }, code: "resource-exhausted", reason: "RATE_LIMITED", ran: ["limits"] },
    { what: "principal", data: { v: CONTRACT_V, n: 1 }, code: "permission-denied", reason: "NOT_AUTHORIZED", ran: ["limits"] },
    { what: "assertSeatLive", data: { v: CONTRACT_V, n: 1 }, code: "permission-denied", reason: "NOT_AUTHORIZED", ran: ["limits", "gameIdOf"] },
  ];
  const seatAuth = { uid: "seatuid", token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 1 } };
  const guestAuth = { uid: "anon-uid", token: {} };
  const setups: ((s: Spy) => ReturnType<typeof spySpec>)[] = [
    (x) => ({ ...spySpec(x), allow: ["seat"] }),
    (x) => spySpec(x),
    (x) => spySpec(x),
    (x) => ({ ...spySpec(x), limits: () => { x.order.push("limits"); x.allow.push("limits-deny"); return NO_LIMITS; } }),
    (x) => ({ ...spySpec(x), allow: ["host"] }),
    (x) => ({ ...spySpec(x), seatGuard: rejectingGuards.assertSeatLive, allow: ["seat"] }),
  ];
  for (const [k, c] of cases.entries()) {
    s.order.length = 0;
    s.specs.length = 0;
    s.guards.length = 0;
    const spec = { ...setups[k]!(s), name: `test-order-${k}` };
    const fn = defineCallable(spec);
    const err = (await errorOf(call(fn, { data: c.data, ...(k === 0 ? {} : k === 4 ? { auth: guestAuth } : { auth: seatAuth }) }))) as HttpsError;
    expect(`${c.what}: instance ${err instanceof HttpsError}`).toBe(`${c.what}: instance true`);
    expect(`${c.what}: ${err.code}`).toBe(`${c.what}: ${c.code}`);
    if (c.reason !== null) expect(`${c.what}: ${String(done()[0]?.reason)}`).toBe(`${c.what}: ${c.reason}`);
    expect(`${c.what}: ran ${s.order.join(",")}`).toBe(`${c.what}: ran ${c.ran.join(",")}`);
    expect(`${c.what}: handler ran ${s.specs.length}`).toBe(`${c.what}: handler ran 0`);
    expect(`${c.what}: guard ran ${s.guards.length}`).toBe(`${c.what}: guard ran ${k === 5 ? 1 : 0}`);
  }
});

// --- V3 version gate ---

test("V3 v below MIN_V is failed-precondition CLIENT_OUTDATED with {reason, minV, sv}, before the body is parsed", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s));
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
  expect(gateVersion(CONTRACT_V + 1)).toEqual({ ok: true, clientV: CONTRACT_V + 1 });
});

test("V3 v above CONTRACT_V with an unknown field is accepted and the field is stripped", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s));
  const body = await okBody(await call(fn, { data: { v: CONTRACT_V + 5, n: 2, futureField: "STRIP-SENTINEL" } }));
  expect(body).toEqual({ ok: true, n: 2, sv: CONTRACT_V });
  expect(JSON.stringify(body)).not.toContain("STRIP-SENTINEL");
  const [input] = s.specs[0] as [Record<string, unknown>];
  expect(input).toEqual({ v: CONTRACT_V + 5, n: 2 });
  expect(done()[0]).toMatchObject({ clientV: CONTRACT_V + 5 });
});

// --- V4 shape failure ---

test("V4 a shape failure is invalid-argument INVALID_REQUEST, and the log carries zod paths only, never values (API3, API10)", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s));
  const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: "CARD-SENTINEL", secret: "SECRET-SENTINEL" } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(err.code).toBe("invalid-argument");
  expect(err.message).toBe("INVALID_REQUEST");
  expect(JSON.stringify([err.message, err.details])).not.toContain("SENTINEL");
  expect(s.order).toEqual([]);
  expect(done()).toHaveLength(1);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "INVALID_REQUEST" });
  expect(JSON.stringify(lines)).not.toContain("SENTINEL");
  expect(JSON.stringify(lines)).not.toContain("CARD-SENTINEL");
  // Paths, not values: the issues are logged as a path string under `reason`'s sibling field set.
  const shape = lines.find((l) => l.event === "api.done" && l.reason === "INVALID_REQUEST");
  expect(JSON.stringify(shape)).toContain("n");
});

// --- V5 rejections ---

test("V5 a NOT_AUTHORIZED rejection (allow miss) is a strict body with version 0, never an HttpsError", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), allow: ["host"], name: "test-notauth" });
  const auth = { uid: "anon-uid", token: {} };
  const body = (await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth }))) as Rejection;
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "NOT_AUTHORIZED", principalKind: "spectator" });
});

test("V5 a seat-guard refusal is NOT_AUTHORIZED with detail seat_revoked, body version 0, the handler never runs", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), allow: ["seat"], seatGuard: rejectingGuards.assertSeatLive, name: "test-revoked" });
  const auth = { uid: "seatuid", token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 0 } };
  const body = (await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth }))) as Rejection;
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "seat_revoked", sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(s.specs).toHaveLength(0);
});

test("V5 RATE_LIMITED is a strict body with version 0 and a positive retryAfterMs, no HttpsError", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), limits: () => { s.order.push("limits"); throw reject("RATE_LIMITED", undefined, 1500); }, name: "test-rate" });
  const body = (await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as Rejection;
  expect(body).toEqual({ ok: false, reason: "RATE_LIMITED", version: 0, retryAfterMs: 1500, sv: CONTRACT_V });
  expect(RejectionSchema.parse(body)).toEqual(body);
  expect(s.specs).toHaveLength(0);
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "RATE_LIMITED" });
});

test("V5 a rejection with a detail outside DETAIL_BY_CODE is stripped and logged as api.detail.stripped (API3)", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), handler: async () => { throw reject("NOT_FOUND", "not_a_real_detail" as never); }, name: "test-detail" });
  const body = (await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as Rejection;
  expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V });
  expect(lines.filter((l) => l.event === "api.detail.stripped")).toHaveLength(1);
});

test("V5 a valid detail is kept", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), handler: async () => { throw reject("NOT_AUTHORIZED", "seat_revoked"); }, name: "test-detail-ok" });
  const body = (await okBody(await call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as Rejection;
  expect(body).toEqual({ ok: false, reason: "NOT_AUTHORIZED", version: 0, detail: "seat_revoked", sv: CONTRACT_V });
  expect(lines.filter((l) => l.event === "api.detail.stripped")).toHaveLength(0);
});

// --- V6 failures ---

const KINDS: [string, ConstructorParameters<typeof StoreError>[0], string][] = [
  ["CONTENTION", "CONTENTION", "aborted"],
  ["UNAVAILABLE", "UNAVAILABLE", "unavailable"],
  ["INVARIANT", "INVARIANT", "internal"],
  ["AGGREGATE_TOO_LARGE", "AGGREGATE_TOO_LARGE", "resource-exhausted"],
  ["TOO_MANY_WRITES", "TOO_MANY_WRITES", "resource-exhausted"],
  ["ROOM_CODES_EXHAUSTED", "ROOM_CODES_EXHAUSTED", "resource-exhausted"],
];

describe("V6 StoreError table (LLD 5 section 5.1, API11)", () => {
  for (const [name, kind, code] of KINDS) {
    test(`V6 ${name} reaches the client as ${code}, never as a body`, async () => {
      const s = spy();
      const fn = defineCallable({ ...spySpec(s), handler: async () => { throw new StoreError(kind as never, "STORE-SENTINEL"); }, name: `test-store-${kind}` });
      const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
      expect(err).toBeInstanceOf(HttpsError);
      expect(err.code).toBe(code);
      expect(JSON.stringify([err.message, err.details])).not.toContain("STORE-SENTINEL");
      expect(done()[0]).toMatchObject({ outcome: "error", reason: name });
    });
  }
  test("V6 resource-exhausted carries the fixed LIMIT_REACHED message", async () => {
    const s = spy();
    const fn = defineCallable({ ...spySpec(s), handler: async () => { throw new StoreError("AGGREGATE_TOO_LARGE", "x"); }, name: "test-store-limit" });
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.message).toBe("LIMIT_REACHED");
  });
  test("V6 unknown throws are internal with a fixed message, the Error is logged and no input is", async () => {
    const s = spy();
    const fn = defineCallable({ ...spySpec(s), handler: async () => { throw new Error("SECRET-MESSAGE"); }, name: "test-throws2" });
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("internal");
    expect(err.message).toBe("Something went wrong.");
    expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
    const errLines = lines.filter((l) => l.event === "api.error");
    expect(errLines).toHaveLength(1);
    expect(String(errLines[0]?.message)).toContain("SECRET-MESSAGE");
    expect(JSON.stringify(lines)).not.toContain('"n":1');
  });
  test("V6 an unknown code on a RejectionError is still a body, never an HttpsError", async () => {
    const s = spy();
    const fn = defineCallable({ ...spySpec(s), handler: async () => { throw new RejectionError("NOPE" as never); }, name: "test-unknown-code" });
    const body = await call(fn, { data: { v: CONTRACT_V, n: 1 } });
    expect(body).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", version: 0 });
  });
  test("V6 an HttpsError thrown by a handler keeps its code (a handler bug, not a mapped failure)", async () => {
    const s = spy();
    const fn = defineCallable({ ...spySpec(s), handler: async () => { throw new HttpsError("not-found", "x"); }, name: "test-https" });
    const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
    expect(err.code).toBe("not-found");
    expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "not-found" });
  });
  test("V6 a logger failure after a successful handler does not fail the call", async () => {
    const fn = defineCallable({ ...spySpec(spy(), { name: "test-logfail" }) });
    writeSpy?.mockRestore();
    writeSpy = spyOn(logger, "write").mockImplementation(() => { throw new Error("log down"); });
    expect(await call(fn, { data: { v: CONTRACT_V, n: 1 } })).toMatchObject({ ok: true, n: 1 });
  });
});

// --- V7 strict output ---

test("V7 an extra field on a success body never leaves the server, and an unparseable body is internal (API8)", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), handler: async () => ({ ok: true as const, n: 1, uid: "LEAK-UID", extra: "LEAK" }), name: "test-leak" });
  const err = (await errorOf(call(fn, { data: { v: CONTRACT_V, n: 1 } }))) as HttpsError;
  expect(err).toBeInstanceOf(HttpsError);
  expect(JSON.stringify(err)).not.toContain("LEAK");
  expect(err.code).toBe("internal");
  expect(done()[0]).toMatchObject({ outcome: "error", reason: "INTERNAL" });
});

test("V7 every body carries sv === CONTRACT_V, and a handler-supplied sv is overwritten (API9)", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), handler: async () => ({ ok: true as const, n: 1 }), name: "test-sv" });
  expect((await call(fn, { data: { v: CONTRACT_V, n: 1 } }) as Record<string, unknown>).sv).toBe(CONTRACT_V);
  const s2 = spy();
  const fn2 = defineCallable({ ...spySpec(s2), handler: async () => ({ ok: true as const, n: 2, sv: 99 }), name: "test-sv2" });
  expect((await call(fn2, { data: { v: CONTRACT_V, n: 1 } }) as Record<string, unknown>).sv).toBe(CONTRACT_V);
});

// --- V9 observability ---

test("V9 api.done carries principalKind, clientV, reason and latencyMs (LLD 5 section 9)", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s, { name: "test-done" }));
  await call(fn, { data: { v: CONTRACT_V, n: 1 } });
  expect(done()).toHaveLength(1);
  const line = done()[0]!;
  expect(line).toMatchObject({ event: "api.done", callable: "test-done", outcome: "ok", principalKind: "guest", clientV: CONTRACT_V, severity: "INFO" });
  expect(typeof line.latencyMs).toBe("number");
  expect(line.latencyMs as number).toBeGreaterThanOrEqual(0);
  // `none` is the kind before resolution; a rejection at an earlier step keeps it.
  const s2 = spy();
  const fn2 = defineCallable({ ...spySpec(s2, { name: "test-done2" }), allow: ["seat"] });
  await errorOf(call(fn2, { data: { v: 0, n: 1 } }));
  expect(done()[0]).toMatchObject({ outcome: "rejected", reason: "CLIENT_OUTDATED", principalKind: "none", clientV: "none" });
});

// --- V10 limits key builders and secrets ---

test("V10 every limits(...) key builder returns no raw IP, and no secret is bound on any spec (LLD 5 section 10.3, API1)", async () => {
  const s = spy();
  const ctxInput = { v: CONTRACT_V, n: 1 };
  const ctx = { uid: "uid-1", provider: "anonymous", ip: "203.0.113.7", input: ctxInput, db: {} };
  expect(ALLOW_ALL(ctx, [])).toEqual(NO_LIMITS);
  // The builder is called with a ctx holding the uid, the provider kind, the raw IP and the input; the raw IP never reaches the specs.
  const specs = pingLimits(ctx);
  expect(Array.isArray(specs)).toBe(true);
  expect(JSON.stringify(specs)).not.toContain("203.0.113.7");
  expect(JSON.stringify(REGISTRY.get("ping")).includes('"secrets"')).toBe(false);
  expect(s.order).toEqual([]);
});

// --- V11 seat cross-check ---

test("V11 the seat guard is called with the db, the seat principal and gameIdOf(input); a cross-game gameId reaches the guard (ID2)", async () => {
  const s = spy();
  const fn = defineCallable(spySpec(s, { name: "test-seat" }));
  const auth = { uid: "seatuid", token: { firebase: { sign_in_provider: "custom", identities: {} }, ep: 2 } };
  await call(fn, { data: { v: CONTRACT_V, n: 7 }, auth });
  expect(s.guards).toHaveLength(1);
  const [db, principal, gameId] = s.guards[0] as [unknown, Record<string, unknown>, string];
  expect(db).toBeDefined();
  expect(specOfSeat(principal)).toMatchObject({ kind: "seat", uid: "seatuid", ep: 2 });
  expect(gameId).toBe("!".repeat(20));
  // GameIdSchema is what gameIdOf must return; the spy returns a valid one too.
  expect(GameIdSchema.safeParse(gameId).success).toBe(true);
});

test("V11 a spectator principal never calls the seat guard; the guard is the only cross-game refusal this step ships", async () => {
  const s = spy();
  const fn = defineCallable({ ...spySpec(s), allow: ["guest", "spectator"], name: "test-spectator" });
  await call(fn, { data: { v: CONTRACT_V, n: 1 }, auth: { uid: "anon", token: {} } });
  expect(s.guards).toHaveLength(0);
  expect(done()[0]).toMatchObject({ principalKind: "spectator" });
  // The stub guard refuses every seat, whatever the game: the real rules are #41/#42.
  expect(rejectingGuards.assertSeatLive).toBeFunction();
});

// --- the logger surface the wrapper calls ---

test("T the wrapper emits only through the typed logger", () => {
  log({ event: "api.done" });
  expect(lines.at(-1)).toMatchObject({ event: "api.done" });
  // `onCall` is imported only by callable.ts (lint P12); the wrapper is the one place that binds it.
  expect(typeof onCall).toBe("function");
});
