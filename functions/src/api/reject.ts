// Rejections (LLD 5 sections 5.1 and 5.2, API11): a typed domain result a handler returns by throwing. The wrapper maps
// it to a body `{ok:false, reason, version: 0, detail?, sv}` with HTTP success, never an `HttpsError`. `recall` is the
// shape of LLD 1's `Rejection` (a returned outcome), so a Store or Engine rejection becomes a body without a translation
// table. `@dc/contracts`' `Rejections` module is #40.

import type { ErrorCode } from "@dc/contracts";

export class RejectionError extends Error {
  readonly reason: ErrorCode;
  readonly detail: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(reason: ErrorCode, detail?: string, retryAfterMs?: number) {
    // The message is never logged or sent; the reason is the wire value.
    super(`rejection: ${reason}`);
    this.name = "RejectionError";
    this.reason = reason;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The throwing form of a body rejection: `throw reject("NOT_AUTHORIZED")`. */
export function reject(reason: ErrorCode, detail?: string, retryAfterMs?: number): RejectionError {
  return new RejectionError(reason, detail, retryAfterMs);
}

/** The fields a `RejectionError` is built from; LLD 1's `Rejection` satisfies it. */
export interface RejectionLike {
  readonly code: ErrorCode;
  readonly detail?: string | undefined;
}

/** A returned rejection (the Store or the Engine's outcome) as the throwable the wrapper maps. */
export function recall(r: RejectionLike): RejectionError {
  return reject(r.code, r.detail);
}
