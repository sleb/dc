// Rejections (LLD 5 sections 5.1 and 5.2, API11): a typed domain result a handler returns by throwing. The wrapper maps
// it to a body `{ok:false, reason, version, detail?, sv}` with HTTP success, never an `HttpsError`. `version` is the
// aggregate version the decision was made against (`0` when no state was read): LLD 5 section 5.1 and LLD 4 ID20 put it
// on every Engine rejection (`STALE`, `WRONG_PHASE`, a join rejection). `recall` is the shape of LLD 1's `Rejection` (a
// returned outcome), so a Store or Engine rejection becomes a body without a translation table. `@dc/contracts`'
// `Rejections` module is #40.

import type { ErrorCode } from "@dc/contracts";

export class RejectionError extends Error {
  readonly reason: ErrorCode;
  readonly detail: string | undefined;
  readonly retryAfterMs: number | undefined;
  /** The decision version; `0` when the handler read no game state (wrapper rejections, rate limits). */
  readonly version: number;

  constructor(reason: ErrorCode, detail?: string, retryAfterMs?: number, version = 0) {
    // The message is never logged or sent; the reason is the wire value.
    super(`rejection: ${reason}`);
    this.name = "RejectionError";
    this.reason = reason;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
    this.version = version;
  }
}

/** The throwing form of a body rejection: `throw reject("NOT_AUTHORIZED")` (or `reject("STALE", undefined, undefined, v)`). */
export function reject(reason: ErrorCode, detail?: string, retryAfterMs?: number, version = 0): RejectionError {
  return new RejectionError(reason, detail, retryAfterMs, version);
}

/** The fields a `RejectionError` is built from; LLD 1's `Rejection` satisfies it, and an outcome that knows its version keeps it. */
export interface RejectionLike {
  readonly code: ErrorCode;
  readonly detail?: string | undefined;
  readonly version?: number | undefined;
}

/** A returned rejection (the Store or the Engine's outcome) as the throwable the wrapper maps. */
export function recall(r: RejectionLike): RejectionError {
  return reject(r.code, r.detail, undefined, r.version ?? 0);
}
