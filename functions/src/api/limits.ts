// The rate limiter (LLD 5 section 7, issue #39): the pure decision, the transactional multi-bucket consume, the refund
// and failure-counted handle, the 24-row bucket table and the two salts. Counters live at `rateLimits/{kind}_{hash}`
// (`RateLimitDoc`, LLD 3 section 2.1) with the hashes of `api/hash.ts`: no raw IP, code, gameId, uid or email reaches a
// document, a field or a log line. Windows are aligned and the counter is read and written in one transaction; if any
// bucket denies, only that bucket's lock is written and no other bucket is incremented (section 7.1, API7).
//
// The deps seam (`LimiterDeps`) is what makes the clock and the salt test-injectable. The production factory reads both
// secrets at call time, never at import, and only after a call has buckets to consume: a callable with no per-IP bucket
// (`ping`) never touches a salt. `#40` and `#42` add rows through `bucket()`; nothing here names a handler.

import { Timestamp } from "firebase-admin/firestore";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { defineInt, defineSecret } from "firebase-functions/params";
import type { Param } from "firebase-functions/params";
import type { LogFields } from "../log";
import { log, safeLog } from "../log";
import { keyHash, logHash } from "./hash";
import { reject } from "./reject";
import type { RejectionError } from "./reject";

/** The counter document (LLD 3 `RateLimitDoc`): numbers, plus the TTL timestamp. */
export interface RateLimitDoc {
  kind: string;
  windowStart: number;
  count: number;
  lockedUntil: number | null;
  expiresAt: Timestamp;
}

/** One bucket's rule (LLD 5 section 7.1). `raw` is null when there is nothing to key on (no raw IP): the bucket is skipped. */
export interface LimitSpec {
  kind: string;
  raw: string | null;
  limit: number;
  windowMs: number;
  lockMs: number;
  mode: "attempt" | "failure";
  cost?: number;
}

/** What `limits(...)` is evaluated with at step 4: no principal exists yet, only who the token claims and the parsed input. */
export interface LimitCtx<I = unknown> {
  db: Firestore;
  uid: string | null;
  /** `auth.token.firebase.sign_in_provider`, or `""` without auth. */
  provider: string;
  /** The HMAC of the client IP (never the address itself: API7); `null` when there is none to key on. */
  ipHash: string | null;
  input: I;
}

/** The handle a handler gets for the refundable and failure-counted buckets (section 7). */
export interface LimitHandle {
  refund(kind: string): Promise<void>;
  fail(kind: string): Promise<void>;
  /**
   * A second consume for a bucket whose key is only known after work (`joinGame`'s `join_game_code` needs the resolved
   * game id). It reuses the call's lazy limiter deps, so a denial's `rate.limited` line still carries `ipHash` (§7.1).
   */
  consumeMore?(specs: readonly LimitSpec[]): Promise<void>;
}

/** A spec's `limits` function. Throwing `reject(...)` from it refuses the call as that body. */
export type LimitFn<I = any> = (c: LimitCtx<I>) => Promise<readonly LimitSpec[]> | readonly LimitSpec[];

/** No buckets: the spec shape is complete and the wrapper still runs step 4. */
export const NO_LIMITS: readonly LimitSpec[] = [];

/** A builder for a callable with no buckets (`ping` passes this). */
export const noLimits: LimitFn = () => NO_LIMITS;

/** The re-exported refusal type, so a builder's doc comment and the wrapper share one import for `throw reject(...)`. */
export type { RejectionError };

// --- the salts (LLD 0 section 7, LLD 5 sections 7.1 and 7.2) ---

/** Names counter documents. Rotating it resets every counter and is the incident lever (section 7.2). */
export const RATE_LIMIT_HASH_SALT = defineSecret("RATE_LIMIT_HASH_SALT");
/** Names ids in log lines, so a log line cannot be joined to a counter document (LLD 0 section 9). */
export const LOG_HASH_SALT = defineSecret("LOG_HASH_SALT");

/** The `ctx.ipHash` of step 4: a 32-hex salted HMAC of the normalized address. Reads the salt when a builder asks for it. */
export const hashIp = (ip: string): string => keyHash(RATE_LIMIT_HASH_SALT.value(), "ip", ip);

// --- the decision ---

const windowStart = (now: number, windowMs: number): number => Math.floor(now / windowMs) * windowMs;
const ttl = (ms: number): Timestamp => Timestamp.fromMillis(ms);

export type StepResult = { allow: true; doc: RateLimitDoc } | { allow: false; doc: RateLimitDoc; retryAfterMs: number };

/**
 * The pure decision (LLD 5 section 7.1). A live lock denies without incrementing; a past lock is ignored and, inside the
 * same window, restarts the count (a lock is a cooldown, not a permanent refusal); an aligned window is counted up to
 * `limit` and denied at `limit + 1` with a lock of `lockMs` (0 means "to the window end"). A `failure` bucket only checks
 * the lock; `refund`/`fail` are the handle's (the transaction's) job.
 */
export function step(d: RateLimitDoc | undefined, s: LimitSpec, now: number): StepResult {
  if (d !== undefined && d.lockedUntil !== null && d.lockedUntil > now) return { allow: false, doc: d, retryAfterMs: d.lockedUntil - now };
  const ws = windowStart(now, s.windowMs);
  const base: RateLimitDoc =
    d !== undefined && d.windowStart === ws
      ? d.lockedUntil !== null && d.lockedUntil <= now
        ? { ...d, count: 0, lockedUntil: null }
        : d
      : { kind: s.kind, windowStart: ws, count: 0, lockedUntil: null, expiresAt: ttl(ws + 2 * s.windowMs) };
  if (s.mode === "failure") return { allow: true, doc: base };
  const count = base.count + (s.cost ?? 1);
  if (count > s.limit) {
    const until = now + (s.lockMs > 0 ? s.lockMs : ws + s.windowMs - now);
    return { allow: false, doc: { ...base, lockedUntil: until, expiresAt: ttl(until + s.windowMs) }, retryAfterMs: until - now };
  }
  return { allow: true, doc: { ...base, count, expiresAt: ttl(ws + 2 * s.windowMs) } };
}

// --- the bucket table (LLD 5 section 7.3) ---

export type BucketKey = "ip" | "uid" | "code" | "gameId";

/** One row of section 7.3. The limit is a `defineInt` param, so an incident needs a redeploy of params, not code. */
export interface Bucket {
  key: BucketKey;
  limit: Param<number>;
  windowMs: number;
  lockMs: number;
  mode: "attempt" | "failure";
  /** Counts a lookup before the work and is decremented by `handle.refund` on a hit (section 7.1, conflict 4). */
  refund: boolean;
}

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const int = (name: string, value: number): Param<number> => defineInt(name, { default: value });

// The table of section 7.3, row for row. Every window is one hour except the two deck rows, which are one-minute windows
// (LLD 8 section 8); the three claim callables share the hourly `claim_uid` row. The "folded" rows (`list_uid`,
// `profile_uid`) are separate rows here because each is its own counter.
const ROWS = {
  code_ip: { key: "ip", limit: int("RATE_LIMIT_CODE_IP", 30), windowMs: HOUR, lockMs: HOUR, mode: "attempt", refund: true },
  code_code: { key: "code", limit: int("RATE_LIMIT_CODE_CODE", 120), windowMs: HOUR, lockMs: 15 * MINUTE, mode: "attempt", refund: false },
  invite_ip: { key: "ip", limit: int("RATE_LIMIT_INVITE_IP", 60), windowMs: HOUR, lockMs: HOUR, mode: "attempt", refund: false },
  join_ip: { key: "ip", limit: int("RATE_LIMIT_JOIN_IP", 20), windowMs: HOUR, lockMs: HOUR, mode: "attempt", refund: false },
  join_game_code: { key: "gameId", limit: int("RATE_LIMIT_JOIN_GAME_CODE", 15), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  join_game_invite: { key: "gameId", limit: int("RATE_LIMIT_JOIN_GAME_INVITE", 40), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  rejoin_fail_ip: { key: "ip", limit: int("RATE_LIMIT_REJOIN_FAIL_IP", 10), windowMs: HOUR, lockMs: HOUR, mode: "failure", refund: false },
  rejoin_fail_game: { key: "gameId", limit: int("RATE_LIMIT_REJOIN_FAIL_GAME", 30), windowMs: HOUR, lockMs: 15 * MINUTE, mode: "failure", refund: false },
  spectate_ip: { key: "ip", limit: int("RATE_LIMIT_SPECTATE_IP", 60), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  reissue_uid: { key: "uid", limit: int("RATE_LIMIT_REISSUE_UID", 30), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  signout_uid: { key: "uid", limit: int("RATE_LIMIT_SIGNOUT_UID", 5), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  vote_uid: { key: "uid", limit: int("RATE_LIMIT_VOTE_UID", 60), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  cmd_uid: { key: "uid", limit: int("RATE_LIMIT_CMD_UID", 600), windowMs: HOUR, lockMs: 5 * MINUTE, mode: "attempt", refund: false },
  draft_uid: { key: "uid", limit: int("RATE_LIMIT_DRAFT_UID", 900), windowMs: HOUR, lockMs: 5 * MINUTE, mode: "attempt", refund: false },
  create_uid: { key: "uid", limit: int("RATE_LIMIT_CREATE_UID", 10), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  create_ip: { key: "ip", limit: int("RATE_LIMIT_CREATE_IP", 30), windowMs: HOUR, lockMs: HOUR, mode: "attempt", refund: false },
  delete_uid: { key: "uid", limit: int("RATE_LIMIT_DELETE_UID", 30), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  list_uid: { key: "uid", limit: int("RATE_LIMIT_LIST_UID", 60), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  profile_uid: { key: "uid", limit: int("RATE_LIMIT_PROFILE_UID", 60), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  push_uid: { key: "uid", limit: int("RATE_LIMIT_PUSH_UID", 20), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
  email_ip: { key: "ip", limit: int("RATE_LIMIT_EMAIL_IP", 20), windowMs: HOUR, lockMs: HOUR, mode: "attempt", refund: false },
  // LLD 8 section 8 (#265): the two deck callables count per uid in one-minute windows with no lock.
  save_uid: { key: "uid", limit: int("RATE_LIMIT_SAVE_UID", 120), windowMs: MINUTE, lockMs: 0, mode: "attempt", refund: false },
  deck_uid: { key: "uid", limit: int("RATE_LIMIT_DECK_UID", 60), windowMs: MINUTE, lockMs: 0, mode: "attempt", refund: false },
  // LLD 8 section 8 (#266): startClaim, previewClaim and claimCards share one hourly bucket per uid.
  claim_uid: { key: "uid", limit: int("RATE_LIMIT_CLAIM_UID", 20), windowMs: HOUR, lockMs: 0, mode: "attempt", refund: false },
} as const satisfies Record<string, Bucket>;

/** The 24 rows of section 7.3, keyed by bucket name. */
export const BUCKETS: Readonly<Record<keyof typeof ROWS, Bucket>> = ROWS;
export type BucketName = keyof typeof BUCKETS;

/** The spec a builder passes to `consume`: the row's numbers and the builder's key (null = nothing to key on). */
export function bucket<N extends BucketName>(name: N, raw: string | null): LimitSpec {
  const b = BUCKETS[name];
  return { kind: name, raw, limit: b.limit.value(), windowMs: b.windowMs, lockMs: b.lockMs, mode: b.mode };
}

/** True for the rows keyed by `ipHash`: the only ones `ip.unresolved` can be about (LLD 5 section 7.2). */
export const isIpBucket = (kind: string): boolean => Object.hasOwn(BUCKETS, kind) && BUCKETS[kind as BucketName].key === "ip";

// --- the transaction ---

/**
 * What `consume` reads the clock, the salt and the log sink from. Tests inject it; production gets `productionLimiter`.
 * `ipLog`/`uidLog` are lazy 12-hex `LOG_HASH_SALT` hashes for the denial line, never the raw values: they are only
 * called when a bucket denies, and a missing log salt yields null rather than failing the call (section 7.1).
 */
export interface LimiterDeps {
  clock: () => number;
  salt: string;
  log: (fields: LogFields) => void;
  callable: string;
  ipLog: () => string | null;
  uidLog: () => string | null;
}

/**
 * Production deps. `RATE_LIMIT_HASH_SALT` is read here, at call time, and an empty value fails the call closed in
 * `consume` (counters need it). `LOG_HASH_SALT` only names log lines, so it is read lazily by `ipLog`/`uidLog` on a
 * denial; a missing or empty secret drops the hash fields instead of turning the RATE_LIMITED body into `internal`.
 */
export function productionLimiter(i: { callable: string; ip: string | null; uid: string | null; clock?: () => number }): LimiterDeps {
  const logHashOf = (raw: string | null): string | null => {
    if (raw === null) return null;
    try {
      const salt = LOG_HASH_SALT.value();
      return salt === "" ? null : logHash(salt, raw);
    } catch {
      return null;
    }
  };
  return {
    clock: i.clock ?? (() => Date.now()),
    salt: RATE_LIMIT_HASH_SALT.value(),
    log,
    callable: i.callable,
    ipLog: () => logHashOf(i.ip),
    uidLog: () => logHashOf(i.uid),
  };
}

const RATE_LIMITS = "rateLimits";
const docId = (salt: string, s: LimitSpec, raw: string): string => `${s.kind}_${keyHash(salt, s.kind, raw)}`;
/** `retryAfterMs` is the remaining lock in whole seconds (section 7.1): never 0, always a multiple of 1000. */
const wholeSeconds = (ms: number): number => Math.max(1000, Math.ceil(ms / 1000) * 1000);

/**
 * Consume every bucket atomically (LLD 5 section 7.1). One transaction reads all counters, runs `step` on each and, if
 * every bucket allows, writes the attempt buckets' new counts; if any denies, only that bucket's lock is written and a
 * `RATE_LIMITED` rejection is thrown after the transaction commits. `failure` buckets are only checked (their counts
 * are `handle.fail`'s). No spec with a key writes nothing and reads no secret, and then `deps` may be omitted; as soon as
 * one spec has a key it is required, so no `rate.limited` line is unattributed and no salt is read implicitly.
 */
export async function consume(db: Firestore, specs: readonly LimitSpec[], deps?: LimiterDeps, later?: () => LimiterDeps): Promise<LimitHandle> {
  const counted = specs.flatMap((spec) => (spec.raw === null ? [] : [{ spec, raw: spec.raw }]));
  const countedKinds = new Set(counted.map((c) => c.spec.kind));
  if (counted.length === 0) return handleOf(db, undefined, specs, countedKinds, later);
  if (deps === undefined) throw new Error("consume: deps are required when a spec has a key");
  const d = deps;
  if (d.salt === "") throw new Error("RATE_LIMIT_HASH_SALT is empty: refusing to write unsalted counters");
  const now = d.clock();
  const targets = counted.map(({ spec, raw }) => ({ spec, ref: db.collection(RATE_LIMITS).doc(docId(d.salt, spec, raw)) }));
  const denial = await db.runTransaction(async (tx: Transaction) => {
    const snaps = await tx.getAll(...targets.map((t) => t.ref));
    const docs = snaps.map((s) => (s.exists ? (s.data() as RateLimitDoc) : undefined));
    const results = docs.map((doc, i) => step(doc, targets[i]!.spec, now));
    const denied = results.findIndex((r) => !r.allow);
    if (denied >= 0) {
      const r = results[denied];
      if (r === undefined || r.allow) throw new Error("unreachable: a denial without a lock time");
      // A live lock is already in the document; only a fresh lock (a new object) is written. Nothing else is touched.
      if (r.doc !== docs[denied]) tx.set(targets[denied]!.ref, r.doc);
      return { bucket: targets[denied]!.spec.kind, retryAfterMs: r.retryAfterMs };
    }
    results.forEach((r, i) => {
      if (targets[i]!.spec.mode === "attempt") tx.set(targets[i]!.ref, r.doc);
    });
    return null;
  }, { maxAttempts: 10 });
  if (denial !== null) {
    const retryAfterMs = wholeSeconds(denial.retryAfterMs);
    // The log hashes are computed only here, on a denial, and `productionLimiter` drops them if the log salt is missing.
    const ipLog = d.ipLog();
    const uidLog = d.uidLog();
    // The fault-tolerant helper: a logger fault must not replace the RATE_LIMITED body the client is owed with internal.
    safeLog(
      {
        event: "rate.limited",
        callable: d.callable,
        bucket: denial.bucket,
        retryAfterMs,
        ...(ipLog === null ? {} : { ipHash: ipLog }),
        ...(uidLog === null ? {} : { uidHash: uidLog }),
      },
      d.log,
    );
    throw reject("RATE_LIMITED", undefined, retryAfterMs);
  }
  return handleOf(db, d, specs, countedKinds, later);
}

/**
 * The refund/fail handle. Both re-read inside a transaction. A bucket the call *declared* but skipped (no raw key) is a
 * no-op — #42 declares `code_ip` with no IP and still refunds it on a hit — while one the call never declared is a
 * handler bug, thrown loudly. `d` is undefined only when nothing was counted, so no skipped kind reaches the db.
 */
function handleOf(db: Firestore, d: LimiterDeps | undefined, declared: readonly LimitSpec[], countedKinds: ReadonlySet<string>, later?: () => LimiterDeps): LimitHandle {
  const byKind = new Map(declared.map((s) => [s.kind, s]));
  const need = (kind: string): LimitSpec | null => {
    const spec = byKind.get(kind);
    if (spec === undefined) throw new Error(`rate limit bucket ${kind} was not consumed by this call`);
    return countedKinds.has(kind) ? spec : null;
  };
  const refOf = (spec: LimitSpec, deps: LimiterDeps): DocumentReference => db.collection(RATE_LIMITS).doc(docId(deps.salt, spec, spec.raw ?? ""));
  return {
    // Refund on hit (section 7.1): one decrement, floor 0, only in the window that was counted. A stale window's doc is TTL's business.
    refund: async (kind) => {
      const spec = need(kind);
      if (spec === null) return;
      if (d === undefined) throw new Error("unreachable: a counted bucket without deps");
      const ref = refOf(spec, d);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const doc = snap.data() as RateLimitDoc;
        if (doc.windowStart !== windowStart(d.clock(), spec.windowMs) || doc.count <= 0) return;
        tx.set(ref, { ...doc, count: doc.count - 1 });
      }, { maxAttempts: 10 });
    },
    // A deferred bucket: build the deps lazily (the wrapper's raw IP is only needed on a denial line) and run the same
    // transactional consume. The returned handle is discarded: a deferred bucket is attempt-counted, not refunded.
    consumeMore: async (more) => {
      const moreDeps = d ?? later?.();
      if (moreDeps === undefined) throw new Error("consumeMore: a keyed bucket needs limiter deps");
      await consume(db, more, moreDeps);
    },
    // A failure-counted bucket: `step` in attempt mode after the failed lookup, so the N + 1th failure locks it.
    fail: async (kind) => {
      const spec = need(kind);
      if (spec === null) return;
      if (d === undefined) throw new Error("unreachable: a counted bucket without deps");
      if (spec.mode !== "failure") throw new Error(`rate limit bucket ${kind} is not failure-counted`);
      const ref = refOf(spec, d);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const doc = snap.exists ? (snap.data() as RateLimitDoc) : undefined;
        const r = step(doc, { ...spec, mode: "attempt" }, d.clock());
        if (r.doc !== doc) tx.set(ref, r.doc);
      }, { maxAttempts: 10 });
    },
  };
}
