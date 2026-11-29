import { beforeAll, expect, test } from "bun:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import type { QueryDocumentSnapshot } from "firebase-admin/firestore";
import type { LogFields } from "../src/log";
import { keyHash } from "../src/api/hash";
import { consume } from "../src/api/limits";
import type { LimitSpec, LimiterDeps, RateLimitDoc } from "../src/api/limits";
import { RejectionError } from "../src/api/reject";

// V3 (LLD 5 sections 7.1, 7.4 and 10.2; API2, API7): `consume` against the Firestore emulator with an injected clock.
// Atomicity across buckets, exact counting under contention, refunds and failure-counted buckets are transactional
// behaviour, so they cannot be proven by the pure `step` tests in functions/src/api/limits.test.ts.
// Every kind here is synthetic and namespaced (`it_`), so nothing collides with the 22 real rows or other suites.

const HOUR = 60 * 60 * 1000;
const NOW = 1_700_000_000_000;
const SALT = "integration-rate-salt";
const RATE = "rateLimits";

const app = getApps().find((a) => a.name === "limits-tests") ?? initializeApp({ projectId: "demo-deepcuts" }, "limits-tests");
const db = getFirestore(app);
const collection = `${RATE}`;

const lines: LogFields[] = [];
const deps = (over: Partial<LimiterDeps> = {}): LimiterDeps => ({
  clock: () => NOW,
  salt: SALT,
  log: (f) => void lines.push(f),
  callable: "test-limits",
  ipLog: () => "0123456789ab",
  uidLog: () => "ba9876543210",
  ...over,
});
const spec = (kind: string, over: Partial<LimitSpec> = {}): LimitSpec => ({ kind, raw: `raw-${kind}`, limit: 5, windowMs: HOUR, lockMs: HOUR, mode: "attempt", ...over });

/** The counter documents for one kind, read back through the emulator. */
async function docsOf(kind: string): Promise<QueryDocumentSnapshot[]> {
  return (await db.collection(collection).where("kind", "==", kind).get()).docs;
}
const countOf = async (kind: string): Promise<number> => (await docsOf(kind)).length;

beforeAll(async () => {
  // Only this suite's kinds: a prefix range leaves #40's real counters and other suites' rows alone.
  const mine = await db.collection(collection).where("kind", ">=", "it_").where("kind", "<=", "it_\uf8ff").get();
  await Promise.all(mine.docs.map((d) => d.ref.delete()));
});

test("V3 a denial by one bucket increments none of the others and writes only the denied bucket's lock", async () => {
  const a = spec("it_atomic_a", { limit: 1 });
  const b = spec("it_atomic_b", { limit: 5 });
  await consume(db, [a, b], deps());
  lines.length = 0;
  const failure = await consume(db, [a, b], deps()).then(
    () => null,
    (e: unknown) => e,
  );
  expect(failure).toBeInstanceOf(RejectionError);
  if (!(failure instanceof RejectionError)) return;
  expect(failure.reason).toBe("RATE_LIMITED");
  expect(failure.version).toBe(0);
  expect(failure.retryAfterMs).toBeGreaterThan(0);
  // The wire wants whole seconds (section 7.1).
  expect((failure.retryAfterMs ?? 0) % 1000).toBe(0);
  const [aDoc] = await docsOf("it_atomic_a");
  const [bDoc] = await docsOf("it_atomic_b");
  expect(aDoc?.data()).toMatchObject({ kind: "it_atomic_a", count: 1 });
  expect((aDoc?.data() as RateLimitDoc).lockedUntil).toBe(NOW + HOUR);
  // B was allowed and counted once by the first call; the denied call did not touch it.
  expect(bDoc?.data()).toMatchObject({ kind: "it_atomic_b", count: 1 });
  expect((bDoc?.data() as RateLimitDoc).lockedUntil).toBeNull();
  // Exactly one rate.limited line, with the bucket and the 12-hex log hashes (never the raw values).
  const limited = lines.filter((l) => l.event === "rate.limited");
  expect(limited).toHaveLength(1);
  expect(limited[0]).toMatchObject({ callable: "test-limits", bucket: "it_atomic_a", retryAfterMs: failure.retryAfterMs, ipHash: "0123456789ab", uidHash: "ba9876543210" });
  expect(String(limited[0]?.ipHash)).toMatch(/^[0-9a-f]{12}$/);
  // Counter ids carry the kind and a 32-hex HMAC; the raw key appears nowhere.
  for (const d of [...(await docsOf("it_atomic_a")), ...(await docsOf("it_atomic_b"))]) {
    expect(d.id).toMatch(/^[a-z_]+_[0-9a-f]{32}$/);
    expect(d.id).not.toContain("raw-");
    expect(JSON.stringify(d.data())).not.toContain("raw-");
    expect(d.id).toBe(`${(d.data() as RateLimitDoc).kind}_${keyHash(SALT, (d.data() as RateLimitDoc).kind, `raw-${(d.data() as RateLimitDoc).kind}`)}`);
  }
});

test(
  "V3 50 consumes on one bucket, ten in flight, count exactly 50",
  async () => {
    // 50 calls with 10 in flight. Fully simultaneous (50 at once) makes the emulator's transaction lock starve the
    // store suites that run in parallel with this file (their clear() gets a 409 and this test times out); the property
    // under test is exact counting under contention, which 10 in flight on one document still exercises.
    const s = spec("it_parallel", { limit: 100 });
    const results: Awaited<ReturnType<typeof consume>>[] = [];
    for (let wave = 0; wave < 5; wave += 1) results.push(...(await Promise.all(Array.from({ length: 10 }, () => consume(db, [s], deps())))));
    expect(results).toHaveLength(50);
    const [doc] = await docsOf("it_parallel");
    expect((doc?.data() as RateLimitDoc).count).toBe(50);
    expect((doc?.data() as RateLimitDoc).lockedUntil).toBeNull();
  },
  60_000,
);

test("V3 refund decrements and floors at 0", async () => {
  const s = spec("it_refund", { limit: 5 });
  const handle = await consume(db, [s], deps());
  await consume(db, [s], deps());
  let [doc] = await docsOf("it_refund");
  expect((doc?.data() as RateLimitDoc).count).toBe(2);
  await handle.refund("it_refund");
  [doc] = await docsOf("it_refund");
  expect((doc?.data() as RateLimitDoc).count).toBe(1);
  await handle.refund("it_refund");
  [doc] = await docsOf("it_refund");
  expect((doc?.data() as RateLimitDoc).count).toBe(0);
  await handle.refund("it_refund");
  [doc] = await docsOf("it_refund");
  expect((doc?.data() as RateLimitDoc).count).toBe(0);
  // A refund of a bucket the call never consumed is a handler bug, not a silent write.
  await expect(handle.refund("it_not_consumed")).rejects.toThrow(/not consumed|unconsumed|it_not_consumed/);
});

test("V3 a failure bucket checks only the lock: consume writes nothing, fail counts and locks at N + 1", async () => {
  const s = spec("it_fail", { limit: 1, mode: "failure" });
  const first = await consume(db, [s], deps());
  expect(await countOf("it_fail")).toBe(0);
  await first.fail("it_fail");
  let [doc] = await docsOf("it_fail");
  expect((doc?.data() as RateLimitDoc)).toMatchObject({ kind: "it_fail", count: 1, lockedUntil: null });
  lines.length = 0;
  // A success is free: consume only checks the lock, so the count stays 1 and nothing is written.
  const second = await consume(db, [s], deps());
  [doc] = await docsOf("it_fail");
  expect((doc?.data() as RateLimitDoc).count).toBe(1);
  expect(lines).toHaveLength(0);
  // The N + 1th failure locks the bucket. The exceeding failure is not counted, exactly as `step` treats the
  // (N + 1)th attempt: the count stays at the limit and the lock is what refuses from now on.
  await second.fail("it_fail");
  [doc] = await docsOf("it_fail");
  expect((doc?.data() as RateLimitDoc)).toMatchObject({ kind: "it_fail", count: 1, lockedUntil: NOW + HOUR });
  // From then on even a would-be success is refused by the lock.
  const denied = await consume(db, [s], deps()).then(
    () => null,
    (e: unknown) => e,
  );
  expect(denied).toBeInstanceOf(RejectionError);
  expect((denied as RejectionError).reason).toBe("RATE_LIMITED");
  expect((denied as RejectionError).retryAfterMs).toBe(HOUR);
  expect(lines.filter((l) => l.event === "rate.limited")[0]).toMatchObject({ bucket: "it_fail", retryAfterMs: HOUR });
  // `fail` on an attempt bucket is a handler bug, not a counted failure.
  const attempt = await consume(db, [spec("it_attempt_bug")], deps());
  await expect(attempt.fail("it_attempt_bug")).rejects.toThrow(/failure|it_attempt_bug/);
});

test("V3 zero specs and a spec with no raw key write nothing", async () => {
  const before = (await db.collection(collection).get()).docs.length;
  await consume(db, [], deps());
  const skipped = await consume(db, [{ ...spec("it_skipped"), raw: null }], deps());
  // The declared kind is a no-op; an undeclared one is still a handler bug, even on the all-skipped handle.
  await expect(skipped.refund("it_skipped")).resolves.toBeUndefined();
  await expect(skipped.refund("anything")).rejects.toThrow(/not consumed|anything/);
  expect((await db.collection(collection).get()).docs.length).toBe(before);
  expect(await countOf("it_skipped")).toBe(0);
  // A bucket with an empty salt fails closed instead of writing a counter keyed by nothing.
  await expect(consume(db, [spec("it_unsalted")], deps({ salt: "" }))).rejects.toThrow(/RATE_LIMIT_HASH_SALT/);
  expect(await countOf("it_unsalted")).toBe(0);
});

test("V3 a declared-but-skipped bucket refunds as a no-op; an undeclared one still throws (#42 shape)", async () => {
  // #42's joinGame: `code_ip` is declared with no IP (skipped) while `code_code` is counted; a hit refunds `code_ip`.
  const ip = spec("it_mixed_ip", { raw: null });
  const code = spec("it_mixed_code", { limit: 5 });
  const handle = await consume(db, [ip, code], deps());
  expect(await countOf("it_mixed_ip")).toBe(0);
  await expect(handle.refund("it_mixed_ip")).resolves.toBeUndefined();
  await expect(handle.fail("it_mixed_ip")).resolves.toBeUndefined();
  await expect(handle.refund("it_undeclared")).rejects.toThrow(/not consumed|it_undeclared/);
  expect((await docsOf("it_mixed_code"))[0]?.data()).toMatchObject({ count: 1, lockedUntil: null });
});

test("V3 a throwing log sink cannot replace the RATE_LIMITED body it owes the client with internal", async () => {
  const s = spec("it_log_fault", { limit: 0 });
  const failure = await consume(db, [s], deps({ log: () => { throw new Error("log sink down"); } })).then(
    () => null,
    (e: unknown) => e,
  );
  expect(failure).toBeInstanceOf(RejectionError);
  if (!(failure instanceof RejectionError)) return;
  expect(failure.reason).toBe("RATE_LIMITED");
  expect(failure.retryAfterMs).toBe(HOUR);
});
