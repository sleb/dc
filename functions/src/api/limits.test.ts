import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { defineCallable, REGISTRY } from "./callable";
import type { CallableSpec } from "./callable";
import { keyHash, logHash } from "./hash";
import { NO_LIMITS, BUCKETS, bucket, consume, LOG_HASH_SALT, productionLimiter, RATE_LIMIT_HASH_SALT, step } from "./limits";
import type { LimitCtx, LimitFn, LimiterDeps, RateLimitDoc } from "./limits";

// V1, V2, V4, V7 (unit half) and V8 of issue #39 (LLD 5 sections 7.1 to 7.4). `step` is pure and table-driven; the
// hashes are HMACs over sentinel payloads; the bucket table is pinned row by row against LLD 5 section 7.3; the
// transactional half (`consume`) runs on the emulator in functions/test-integration/limits.test.ts.

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const WS = 1_699_995_600_000; // a whole hour, so window alignment is exact
const NOW = WS + 90_000; // inside the window, not at its start

// The secret params read their value from the environment at call time; unit tests set dummies as the emulator does.
process.env["RATE_LIMIT_HASH_SALT"] = "unit-rate-salt";
process.env["LOG_HASH_SALT"] = "unit-log-salt";

const at = (ms: number) => Timestamp.fromMillis(ms);
const doc = (over: Partial<RateLimitDoc> = {}): RateLimitDoc => ({ kind: "test_bucket", windowStart: WS, count: 0, lockedUntil: null, expiresAt: at(WS + 2 * HOUR), ...over });
const spec = (over: Partial<Parameters<typeof step>[1]> = {}): Parameters<typeof step>[1] => ({ kind: "test_bucket", raw: "raw-key", limit: 3, windowMs: HOUR, lockMs: HOUR, mode: "attempt", ...over });

// --- V1 step (pure) ---

describe("V1 step", () => {
  test("V1 allows at the limit and denies at limit + 1; the denial locks without incrementing", () => {
    const s = spec({ limit: 3 });
    let d: RateLimitDoc | undefined;
    for (let i = 1; i <= 3; i += 1) {
      const r = step(d, s, NOW);
      expect(r.allow).toBe(true);
      d = r.doc;
      expect(d.count).toBe(i);
    }
    const denied = step(d, s, NOW);
    expect(denied.allow).toBe(false);
    if (denied.allow) return;
    expect(denied.doc.count).toBe(3);
    expect(denied.doc.lockedUntil).toBe(NOW + HOUR);
    expect(denied.retryAfterMs).toBe(HOUR);
    // A second request while locked is denied by the lock, and writes nothing new.
    const again = step(denied.doc, s, NOW + 1);
    expect(again.allow).toBe(false);
    if (again.allow) return;
    expect(again.retryAfterMs).toBe(HOUR - 1);
    expect(again.doc).toBe(denied.doc);
  });

  test("V1 a lock of 0 lasts to the end of the window", () => {
    const s = spec({ limit: 1, lockMs: 0 });
    const denied = step(doc({ count: 1 }), s, NOW);
    expect(denied.allow).toBe(false);
    if (denied.allow) return;
    expect(denied.doc.lockedUntil).toBe(WS + HOUR);
    expect(denied.retryAfterMs).toBe(WS + HOUR - NOW);
  });

  test("V1 windows are aligned: a counter from the previous window starts again at 1", () => {
    const s = spec({ limit: 3 });
    const r = step(doc({ windowStart: WS - HOUR, count: 3, lockedUntil: null }), s, NOW);
    expect(r.allow).toBe(true);
    expect(r.doc).toMatchObject({ windowStart: WS, count: 1, lockedUntil: null });
    expect(r.doc.expiresAt.toMillis()).toBe(WS + 2 * HOUR);
  });

  test("V1 an expired lock is ignored and cleared; a live lock is honoured", () => {
    const s = spec({ limit: 3 });
    const expired = step(doc({ lockedUntil: NOW - 1 }), s, NOW);
    expect(expired.allow).toBe(true);
    expect(expired.doc.lockedUntil).toBeNull();
    const live = step(doc({ lockedUntil: NOW + 5 }), s, NOW);
    expect(live.allow).toBe(false);
    if (live.allow) return;
    expect(live.retryAfterMs).toBe(5);
  });

  test("V1 a lock is a cooldown: past it in the same window the count restarts, so the next call is allowed", () => {
    const s = spec({ limit: 3, lockMs: MIN });
    // Fill the bucket, then deny the next attempt: it locks and, by design, does not count the denied request.
    let d: RateLimitDoc | undefined;
    for (let i = 1; i <= 3; i += 1) d = step(d, s, NOW).doc;
    const denied = step(d, s, NOW);
    expect(denied.allow).toBe(false);
    if (denied.allow) return;
    expect(denied.doc.count).toBe(3);
    expect(denied.doc.lockedUntil).toBe(NOW + MIN);
    // The clock moves past the lock but stays inside the window: the quota restarts instead of re-locking at limit + 1.
    const after = step(denied.doc, s, NOW + MIN + 1);
    expect(after.allow).toBe(true);
    expect(after.doc).toMatchObject({ windowStart: WS, count: 1, lockedUntil: null });
  });

  test("V1 a live lock wins over a stale window (TTL may lag behind the lock)", () => {
    const s = spec({ limit: 100 });
    const r = step(doc({ windowStart: WS - 3 * HOUR, count: 7, lockedUntil: NOW + 60_000 }), s, NOW);
    expect(r.allow).toBe(false);
    if (r.allow) return;
    expect(r.retryAfterMs).toBe(60_000);
  });

  test("V1 a missing document starts a fresh counter at 1", () => {
    const r = step(undefined, spec({ kind: "fresh_kind" }), NOW);
    expect(r.allow).toBe(true);
    expect(r.doc).toMatchObject({ kind: "fresh_kind", windowStart: WS, count: 1, lockedUntil: null });
  });

  test("V1 failure mode only checks the lock: it never increments and never writes a count", () => {
    const s = spec({ limit: 1, mode: "failure" });
    const allowed = step(doc({ count: 5, lockedUntil: null }), s, NOW);
    expect(allowed.allow).toBe(true);
    expect(allowed.doc.count).toBe(5);
    const locked = step(doc({ count: 1, lockedUntil: NOW + 10 }), s, NOW);
    expect(locked.allow).toBe(false);
    if (locked.allow) return;
    expect(locked.retryAfterMs).toBe(10);
  });

  test("V1 cost counts more than one unit per call", () => {
    const s = spec({ limit: 5, cost: 3 });
    const first = step(undefined, s, NOW);
    expect(first.allow).toBe(true);
    expect(first.doc.count).toBe(3);
    const second = step(first.doc, s, NOW);
    expect(second.allow).toBe(false);
    expect(second.doc.count).toBe(3);
  });
});

// --- V2 hashes and privacy ---

describe("V2 keyHash and logHash", () => {
  const SALT = "salt-one";
  const sentinels = ["203.0.113.7", "BQRS", "abcdefghij0123456789", "uid-sentinel-1", "host@example.test"];

  test("V2 keyHash is 32 hex, stable per (salt, kind, raw), and differs across kinds, salts and raws", () => {
    const h = keyHash(SALT, "code_ip", "203.0.113.7");
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(keyHash(SALT, "code_ip", "203.0.113.7")).toBe(h);
    expect(keyHash(SALT, "invite_ip", "203.0.113.7")).not.toBe(h);
    expect(keyHash("salt-two", "code_ip", "203.0.113.7")).not.toBe(h);
    expect(keyHash(SALT, "code_ip", "203.0.113.8")).not.toBe(h);
  });

  test("V2 a counter's document id carries the kind and the hash, never the raw value", () => {
    for (const kind of ["code_ip", "code_code", "join_game_invite", "cmd_uid", "email_ip"]) {
      for (const raw of sentinels) {
        const id = `${kind}_${keyHash(SALT, kind, raw)}`;
        expect(id).toMatch(/^[a-z_]+_[0-9a-f]{32}$/);
        expect(id).not.toContain(raw);
      }
    }
  });

  test("V2 logHash is 12 hex and never equals the counter hash", () => {
    const h = logHash("log-salt", "203.0.113.7");
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    expect(h).not.toBe(keyHash(SALT, "code_ip", "203.0.113.7").slice(0, 12));
    expect(logHash("log-salt", "203.0.113.7")).toBe(h);
    expect(logHash("log-salt", "uid-sentinel-1")).not.toBe(h);
  });

  test("V2 an empty salt throws instead of writing an unsalted counter", () => {
    expect(() => keyHash("", "code_ip", "203.0.113.7")).toThrow(/RATE_LIMIT_HASH_SALT/);
    expect(() => logHash("", "203.0.113.7")).toThrow(/LOG_HASH_SALT/);
  });
});

// --- V4 the bucket table (LLD 5 section 7.3) ---

type Row = readonly [kind: string, key: "ip" | "uid" | "code" | "gameId", param: string, limit: number, windowMs: number, lockMs: number, mode: "attempt" | "failure", refund: boolean];
const ROWS: readonly Row[] = [
  ["code_ip", "ip", "RATE_LIMIT_CODE_IP", 30, HOUR, HOUR, "attempt", true],
  ["code_code", "code", "RATE_LIMIT_CODE_CODE", 120, HOUR, 15 * MIN, "attempt", false],
  ["invite_ip", "ip", "RATE_LIMIT_INVITE_IP", 60, HOUR, HOUR, "attempt", false],
  ["join_ip", "ip", "RATE_LIMIT_JOIN_IP", 20, HOUR, HOUR, "attempt", false],
  ["join_game_code", "gameId", "RATE_LIMIT_JOIN_GAME_CODE", 15, HOUR, 0, "attempt", false],
  ["join_game_invite", "gameId", "RATE_LIMIT_JOIN_GAME_INVITE", 40, HOUR, 0, "attempt", false],
  ["rejoin_fail_ip", "ip", "RATE_LIMIT_REJOIN_FAIL_IP", 10, HOUR, HOUR, "failure", false],
  ["rejoin_fail_game", "gameId", "RATE_LIMIT_REJOIN_FAIL_GAME", 30, HOUR, 15 * MIN, "failure", false],
  ["spectate_ip", "ip", "RATE_LIMIT_SPECTATE_IP", 60, HOUR, 0, "attempt", false],
  ["reissue_uid", "uid", "RATE_LIMIT_REISSUE_UID", 30, HOUR, 0, "attempt", false],
  ["signout_uid", "uid", "RATE_LIMIT_SIGNOUT_UID", 5, HOUR, 0, "attempt", false],
  ["vote_uid", "uid", "RATE_LIMIT_VOTE_UID", 60, HOUR, 0, "attempt", false],
  ["cmd_uid", "uid", "RATE_LIMIT_CMD_UID", 600, HOUR, 5 * MIN, "attempt", false],
  ["draft_uid", "uid", "RATE_LIMIT_DRAFT_UID", 900, HOUR, 5 * MIN, "attempt", false],
  ["create_uid", "uid", "RATE_LIMIT_CREATE_UID", 10, HOUR, 0, "attempt", false],
  ["create_ip", "ip", "RATE_LIMIT_CREATE_IP", 30, HOUR, HOUR, "attempt", false],
  ["delete_uid", "uid", "RATE_LIMIT_DELETE_UID", 30, HOUR, 0, "attempt", false],
  ["list_uid", "uid", "RATE_LIMIT_LIST_UID", 60, HOUR, 0, "attempt", false],
  ["profile_uid", "uid", "RATE_LIMIT_PROFILE_UID", 60, HOUR, 0, "attempt", false],
  ["push_uid", "uid", "RATE_LIMIT_PUSH_UID", 20, HOUR, 0, "attempt", false],
  ["email_ip", "ip", "RATE_LIMIT_EMAIL_IP", 20, HOUR, HOUR, "attempt", false],
  // LLD 8 section 8: the two deck callables count per uid in one-minute windows with no lock; the three claim
  // callables share one hourly bucket.
  ["save_uid", "uid", "RATE_LIMIT_SAVE_UID", 120, MIN, 0, "attempt", false],
  ["deck_uid", "uid", "RATE_LIMIT_DECK_UID", 60, MIN, 0, "attempt", false],
  ["claim_uid", "uid", "RATE_LIMIT_CLAIM_UID", 20, HOUR, 0, "attempt", false],
];

// The table of section 7.3. At runtime an int param reads the deploy's env (the CLI resolves the default into it), so
// the test does the same for every row below; `options.default` is asserted separately as the pinned default.
for (const [, , param, limit] of ROWS) process.env[param] = String(limit);

describe("V4 the 24-row bucket table", () => {
  test("V4 every row of section 7.3 is present, with its key kind, param name, default, window, lock, mode and refund flag", () => {
    expect(ROWS).toHaveLength(24);
    expect(Object.keys(BUCKETS)).toHaveLength(24);
    for (const [kind, key, param, limit, windowMs, lockMs, mode, refund] of ROWS) {
      const row = BUCKETS[kind as keyof typeof BUCKETS];
      expect(row).toBeDefined();
      expect(row.key).toBe(key);
      expect(row.limit.name).toBe(param);
      // The default is what the CLI bakes into the deploy when the env file omits the name (LLD 0 section 7).
      expect(row.limit.options.default).toBe(limit);
      expect(row.limit.value()).toBe(limit);
      expect(row.windowMs).toBe(windowMs);
      expect(row.lockMs).toBe(lockMs);
      expect(row.mode).toBe(mode);
      expect(row.refund).toBe(refund);
    }
    // The table is exactly the rows above: no extra kind survives a typo.
    expect(Object.keys(BUCKETS).sort()).toEqual(ROWS.map((r) => r[0]).sort());
    // R2 (LLD 8 section 8): the deck buckets are 60 s windows with no lock; claim_uid is 20/h with no lock.
    expect(BUCKETS.save_uid).toMatchObject({ key: "uid", windowMs: MIN, lockMs: 0, mode: "attempt" });
    expect(BUCKETS.deck_uid).toMatchObject({ key: "uid", windowMs: MIN, lockMs: 0, mode: "attempt" });
    expect(BUCKETS.claim_uid).toMatchObject({ key: "uid", windowMs: HOUR, lockMs: 0, mode: "attempt" });
    expect([BUCKETS.save_uid.limit.options.default, BUCKETS.deck_uid.limit.options.default, BUCKETS.claim_uid.limit.options.default]).toEqual([120, 60, 20]);
  });

  test("V4 bucket(name, raw) returns the spec a builder passes to the limiter", () => {
    for (const [kind, , , limit, windowMs, lockMs, mode] of ROWS) {
      expect(bucket(kind as keyof typeof BUCKETS, "raw-value")).toEqual({ kind, raw: "raw-value", limit, windowMs, lockMs, mode });
    }
    // Nothing to key on: the spec is still declared, so the wrapper can report `ip.unresolved` for it.
    expect(bucket("code_ip", null)).toEqual({ kind: "code_ip", raw: null, limit: 30, windowMs: HOUR, lockMs: HOUR, mode: "attempt" });
  });

  test("V4 the IP-keyed rows are exactly the ones an unresolved IP can skip", () => {
    const ipRows = ROWS.filter((r) => r[1] === "ip").map((r) => r[0]);
    expect(ipRows).toEqual(["code_ip", "invite_ip", "join_ip", "rejoin_fail_ip", "spectate_ip", "create_ip", "email_ip"]);
    for (const kind of ipRows) expect(BUCKETS[kind as keyof typeof BUCKETS].key).toBe("ip");
  });

  test("V4 the staging env file sets every limit to the table's default, and TRUSTED_HOPS", async () => {
    const text = await Bun.file(join(import.meta.dir, "../../.env.deepcuts-staging")).text();
    const env = new Map<string, string>();
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (t === "" || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i > 0) env.set(t.slice(0, i), t.slice(i + 1));
    }
    for (const [, , param, limit] of ROWS) expect([param, env.get(param)]).toEqual([param, String(limit)]);
    expect(env.get("TRUSTED_HOPS")).toBe("0");
    // A typo'd param name silently adds a param; the file and the table must name the same set.
    expect([...env.keys()].filter((k) => k.startsWith("RATE_LIMIT_")).sort()).toEqual(ROWS.map((r) => r[2]).sort());
    // R8: the per-email cap is not enforceable (the blocking event carries no recipient), so its row and env key are gone.
    expect(env.has("RATE_LIMIT_EMAIL_ADDR")).toBe(false);
  });

  test("H3 the demo emulator env sets APP_ORIGIN and the emulator-only email cap, and never opens the emulator gate (R5)", async () => {
    const text = await Bun.file(join(import.meta.dir, "../../.env.demo-deepcuts")).text();
    const env = new Map<string, string>();
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (t === "" || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i > 0) env.set(t.slice(0, i), t.slice(i + 1));
    }
    // The Auth emulator invokes `beforeEmailSent` on every host creation, and the integration suite creates more hosts
    // than the staging 20/h cap; the cap itself is H6's unit table and staging keeps its own value.
    expect([...env.keys()].sort()).toEqual(["APP_ORIGIN", "RATE_LIMIT_EMAIL_IP"]);
    expect(env.get("APP_ORIGIN")).toMatch(/^https?:\/\//);
    expect(env.get("RATE_LIMIT_EMAIL_IP")).toBe("1000");
    expect(text).not.toMatch(/^\s*(export\s+)?FUNCTIONS_EMULATOR\s*=/m);
  });

  test("H3 each host builder returns its §7.3 rows and no raw IP", async () => {
    const { createLimits, listLimits, profileLimits, signOutLimits } = await import("../identity/host");
    const ctx: LimitCtx<{ v: number }> = { db: {} as never, uid: "uid-sentinel-1", provider: "password", ipHash: "f".repeat(32), input: { v: 1 } };
    expect(await (profileLimits as LimitFn<{ v: number }>)(ctx)).toEqual([{ kind: "profile_uid", raw: "uid-sentinel-1", limit: 60, windowMs: HOUR, lockMs: 0, mode: "attempt" }]);
    expect(await (listLimits as LimitFn<{ v: number }>)(ctx)).toEqual([{ kind: "list_uid", raw: "uid-sentinel-1", limit: 60, windowMs: HOUR, lockMs: 0, mode: "attempt" }]);
    expect(await (signOutLimits as LimitFn<{ v: number }>)(ctx)).toEqual([{ kind: "signout_uid", raw: "uid-sentinel-1", limit: 5, windowMs: HOUR, lockMs: 0, mode: "attempt" }]);
    expect(await (createLimits as LimitFn<{ v: number }>)(ctx)).toEqual([
      { kind: "create_uid", raw: "uid-sentinel-1", limit: 10, windowMs: HOUR, lockMs: 0, mode: "attempt" },
      { kind: "create_ip", raw: "f".repeat(32), limit: 30, windowMs: HOUR, lockMs: HOUR, mode: "attempt" },
    ]);
    for (const spec of [...(await (createLimits as LimitFn<{ v: number }>)(ctx)), ...(await (listLimits as LimitFn<{ v: number }>)(ctx))]) expect(String(spec.raw ?? "")).not.toMatch(/\d{1,3}(\.\d{1,3}){3}/);
  });
});

// --- V7 the secret seam (unit half) ---

const depsOf = (over: Partial<LimiterDeps> = {}): LimiterDeps => ({ clock: () => NOW, salt: "unit-rate-salt", log: () => undefined, callable: "test-callable", ipLog: () => null, uidLog: () => null, ...over });

describe("V7 secrets and the deps seam", () => {
  test("V7 consume with NO_LIMITS never reads a secret and returns a handle", async () => {
    const spies = [spyOn(RATE_LIMIT_HASH_SALT, "value"), spyOn(LOG_HASH_SALT, "value")];
    try {
      const handle = await consume({} as never, NO_LIMITS);
      expect(typeof handle.refund).toBe("function");
      expect(typeof handle.fail).toBe("function");
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("V7 consume without deps is allowed only when no spec has a key", async () => {
    // A declared but skipped bucket writes nothing, so no salt is read; an undeclared kind is still a handler bug.
    const skipped = await consume({} as never, [{ ...spec(), raw: null }]);
    await expect(skipped.refund("test_bucket")).resolves.toBeUndefined();
    await expect(skipped.fail("test_bucket")).resolves.toBeUndefined();
    await expect(skipped.refund("never_declared")).rejects.toThrow(/not consumed|never_declared/);
    await expect(skipped.fail("never_declared")).rejects.toThrow(/not consumed|never_declared/);
    // A keyed bucket has no production-shaped deps here: refuse rather than invent unattributed ones.
    await expect(consume({} as never, [spec()])).rejects.toThrow(/deps/);
  });

  test("V7 an empty salt fails closed, before any counter is read or written", async () => {
    const specs = [bucket("cmd_uid", "uid-sentinel-1")];
    // The db is a bare object: reaching a transaction would be a different error, so the message proves the order.
    await expect(consume({} as never, specs, depsOf({ salt: "" }))).rejects.toThrow(/RATE_LIMIT_HASH_SALT/);
  });

  test("V7 productionLimiter reads both salts at call time and returns 12-hex log hashes", () => {
    const d = productionLimiter({ callable: "ping", ip: "203.0.113.7", uid: "uid-sentinel-1" });
    expect(d.callable).toBe("ping");
    expect(d.salt).toBe("unit-rate-salt");
    expect(d.ipLog()).toBe(logHash("unit-log-salt", "203.0.113.7"));
    expect(d.uidLog()).toBe(logHash("unit-log-salt", "uid-sentinel-1"));
    expect(d.ipLog()).toMatch(/^[0-9a-f]{12}$/);
    expect(d.uidLog()).toMatch(/^[0-9a-f]{12}$/);
    const none = productionLimiter({ callable: "ping", ip: null, uid: null });
    expect([none.ipLog(), none.uidLog()]).toEqual([null, null]);
  });

  test("V7 LOG_HASH_SALT is read lazily and never fails the call: a missing salt drops the hashes", () => {
    const spy = spyOn(LOG_HASH_SALT, "value").mockReturnValue("");
    try {
      const d = productionLimiter({ callable: "test-callable", ip: "203.0.113.7", uid: "uid-sentinel-1" });
      // Construction reads only the counter salt; the log salt waits for a denial.
      expect(spy).not.toHaveBeenCalled();
      expect([d.ipLog(), d.uidLog()]).toEqual([null, null]);
    } finally {
      spy.mockRestore();
    }
    const throwing = spyOn(LOG_HASH_SALT, "value").mockImplementation(() => {
      throw new Error("LOG_HASH_SALT has no value");
    });
    try {
      const d = productionLimiter({ callable: "test-callable", ip: "203.0.113.7", uid: "uid-sentinel-1" });
      expect([d.ipLog(), d.uidLog()]).toEqual([null, null]);
    } finally {
      throwing.mockRestore();
    }
  });

  test("V7 no API module reads a secret into a module-level binding (source scan)", async () => {
    // The forbidden shape is a read at import time: `const SALT = RATE_LIMIT_HASH_SALT.value()`. A call inside a
    // function body (an arrow or a method) is the point of the seam and does not match.
    const directRead = /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*(?:\s*:\s*[^=]+)?\s*=\s*[^()]*\.value\(\s*\)\s*;?\s*$/;
    const offenders: string[] = [];
    for (const file of ["limits.ts", "ip.ts", "hash.ts", "callable.ts"]) {
      const text = await Bun.file(join(import.meta.dir, file)).text();
      text.split("\n").forEach((line, i) => {
        if (directRead.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
    // And the only `.value()` call sites are inside functions: none is a bare top-level expression statement.
    for (const file of ["limits.ts", "ip.ts", "hash.ts", "callable.ts"]) {
      const text = await Bun.file(join(import.meta.dir, file)).text();
      expect(text.split("\n").filter((l) => /^\S.*\.value\(\);?$/.test(l))).toEqual([]);
    }
  });
});

// --- V8 the table is the builders' extension point ---

const V8_INPUT = z.object({ v: z.number().int().min(1), n: z.number().int() });
const V8_OUTPUT = z.strictObject({ ok: z.literal(true), sv: z.number().int() });

afterEach(() => {
  for (const k of [...REGISTRY.keys()]) if (k.startsWith("test-")) REGISTRY.delete(k);
});

// The registry-wide no-raw-IP assertion is V10 in callable.test.ts; this case proves only the builder shape.
test("V8 a #40-shaped builder using bucket() works unmodified", async () => {
  const s: CallableSpec<{ v: number; n: number }, z.infer<typeof V8_OUTPUT>> = {
    name: "test-v8",
    input: V8_INPUT,
    output: V8_OUTPUT,
    allow: ["guest"],
    limits: (c) => [bucket("cmd_uid", c.uid)],
    runtime: (REGISTRY.get("ping")?.runtime ?? { memory: "256MiB", cpu: 1, timeoutSeconds: 10, maxInstances: 3, concurrency: 80 }),
    handler: async () => ({ ok: true as const }),
  };
  defineCallable(s);
  const ctx: LimitCtx<{ v: number }> = { db: {} as never, uid: "uid-sentinel-1", provider: "custom", ipHash: "f".repeat(32), input: { v: 1 } };
  const specs = await REGISTRY.get("test-v8")!.limits(ctx);
  expect(specs).toEqual([{ kind: "cmd_uid", raw: "uid-sentinel-1", limit: 600, windowMs: HOUR, lockMs: 5 * MIN, mode: "attempt" }]);
  // The builder saw a hash, never an address, and the spec carries only the uid it was handed.
  for (const spec of specs) expect(String(spec.raw ?? "")).not.toMatch(/\d{1,3}(\.\d{1,3}){3}/);
});

// --- J11 the deferred consume ---

test("J11 consumeMore reuses the lazy deps: the deferred denial is RATE_LIMITED and its log line carries ipHash", async () => {
  const GAME = "g".repeat(20);
  const docs = new Map<string, RateLimitDoc>();
  const db = {
    collection: () => ({ doc: (id: string) => ({ id }) }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        getAll: async (...refs: { id: string }[]) => refs.map((ref) => ({ exists: docs.has(ref.id), data: () => docs.get(ref.id) })),
        set: (ref: { id: string }, data: RateLimitDoc) => void docs.set(ref.id, data),
      }),
  };
  const lines: unknown[] = [];
  const deps = depsOf({ log: (f) => void lines.push(f), ipLog: () => "abc123abc123", uidLog: () => null });
  const handle = await consume(db as never, [], undefined, () => deps);
  const deferred = bucket("join_game_code", GAME);
  const id = `${deferred.kind}_${keyHash("unit-rate-salt", deferred.kind, GAME)}`;
  docs.set(id, { kind: deferred.kind, windowStart: WS, count: 15, lockedUntil: null, expiresAt: at(WS + 2 * HOUR) });
  await expect(handle.consumeMore!([deferred])).rejects.toMatchObject({ reason: "RATE_LIMITED" });
  expect(lines.at(-1)).toMatchObject({ event: "rate.limited", callable: "test-callable", bucket: "join_game_code", ipHash: "abc123abc123" });
});

test("J11 an allowed deferred consume writes exactly that counter and logs no denial", async () => {
  const GAME = "g".repeat(20);
  const docs = new Map<string, RateLimitDoc>();
  const db = {
    collection: () => ({ doc: (id: string) => ({ id }) }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        getAll: async (...refs: { id: string }[]) => refs.map((ref) => ({ exists: docs.has(ref.id), data: () => docs.get(ref.id) })),
        set: (ref: { id: string }, data: RateLimitDoc) => void docs.set(ref.id, data),
      }),
  };
  const lines: unknown[] = [];
  const deps = depsOf({ log: (f) => void lines.push(f), ipLog: () => "abc123abc123", uidLog: () => null });
  const handle = await consume(db as never, [], undefined, () => deps);
  const deferred = bucket("join_game_code", GAME);
  await handle.consumeMore!([deferred]);
  const id = `${deferred.kind}_${keyHash("unit-rate-salt", deferred.kind, GAME)}`;
  expect([...docs.keys()]).toEqual([id]);
  expect(docs.get(id)?.count).toBe(1);
  expect(lines).toEqual([]);
});
