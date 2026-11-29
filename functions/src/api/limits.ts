// The rate limiter's types, and an allow-all stub (LLD 5 section 4.2 step 4, section 7). This is a STUB: `#39` owns the
// real implementation (sections 7.1 to 7.4: HMAC-keyed counters under `rateLimits`, fixed windows, multi-bucket
// atomicity, refunds, failure-counted buckets, the salts in `RATE_LIMIT_HASH_SALT`, the buckets of 7.3) and replaces this
// file. Until then `consume` lets every request through and writes no counter document, so nothing here hashes a key,
// binds a secret or reads Firestore. The types below are the interface `#39` builds behind and `#40`/`#42` call.

import type { Firestore } from "firebase-admin/firestore";
import type { RejectionError } from "./reject";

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
  /** The normalized client IP for the request only; a builder returns hashes or null, never this value (API7). */
  ip: string | null;
  input: I;
}

/** The handle a handler gets for the refundable and failure-counted buckets (section 7). */
export interface LimitHandle {
  refund(kind: string): Promise<void>;
  fail(kind: string): Promise<void>;
}

/** A spec's `limits` function. Throwing `reject(...)` from it refuses the call as that body. */
export type LimitFn<I = any> = (c: LimitCtx<I>) => Promise<readonly LimitSpec[]> | readonly LimitSpec[];

/** No buckets: the spec shape is complete and the wrapper still runs step 4. */
export const NO_LIMITS: readonly LimitSpec[] = [];

const noopHandle: LimitHandle = { refund: async () => undefined, fail: async () => undefined };

/** The allow-all stub: every bucket allows. `#39` replaces this with the transactional increment of section 7.1. */
export const consume = async (db: Firestore, specs: readonly LimitSpec[]): Promise<LimitHandle> => {
  void db;
  void specs;
  return noopHandle;
};

/** A builder for a callable with no buckets. */
export const noLimits: LimitFn = () => NO_LIMITS;

/** `ping`'s builder: no buckets (kept named so the registry test can inspect a real builder). */
export const pingLimits: LimitFn = () => NO_LIMITS;

/** The re-exported refusal type, so a builder's doc comment and the wrapper share one import for `throw reject(...)`. */
export type { RejectionError };
