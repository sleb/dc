// `beforeEmailSent` (LLD 5 section 8.1, LLD 4 section 3.3; #41): the per-IP cap on host sign-in emails. The pinned
// `firebase-functions` 7.4.0 event carries `ipAddress`, `userAgent` and `emailType` but no recipient address, so the
// per-email `email_addr` bucket is not enforceable and is not built (the LLD records the residual). A cap hit is the one
// failure that blocks the send (`resource-exhausted`); any infrastructure error — a missing salt, a Firestore fault, a
// limiter throw — fails OPEN and logs `email.guard.error`, because a blocking-function error would block all host
// sign-in. The handler's event type names only `ipAddress`, so no code path can read or log the user record.
import { beforeEmailSent as onBeforeEmailSent } from "firebase-functions/v2/identity";
import type { AuthBlockingEvent } from "firebase-functions/v2/identity";
import { HttpsError } from "firebase-functions/v2/https";
import type { LogFields } from "../log";
import { log, safeLog } from "../log";
import { db } from "../firebase";
import { normalizeIp } from "./ip";
import { bucket, consume as consumeBuckets, hashIp, LOG_HASH_SALT, productionLimiter, RATE_LIMIT_HASH_SALT } from "./limits";
import type { LimitSpec } from "./limits";
import { RejectionError } from "./reject";
import { FN_RUNTIME, REGION } from "./callable";

/** What the handler needs: the per-IP consume and a log sink, both injectable for the unit table. */
export interface EmailGuardDeps {
  /** Consume the per-IP bucket for `ip`; throws `RATE_LIMITED` when the cap is hit. */
  consume(ip: string): Promise<void>;
  log(fields: LogFields): void;
}

/**
 * The production IP -> bucket mapping (LLD 5 sections 7.3 and 8.1): normalize, hash once for the bucket key, and leave
 * the counter's second hash to `consume` (`email_ip_{keyHash(salt, kind, ipHash)}`). Exported so the mapping — the bucket
 * name, its limit and the absence of a raw address — is tested without the emulator's blocking-function IP.
 */
export function emailIpBucket(rawIp: string): { ip: string; spec: LimitSpec } | null {
  const ip = normalizeIp(rawIp);
  if (ip === null) return null;
  return { ip, spec: bucket("email_ip", hashIp(ip)) };
}

/** Production: normalize the address, hash it with the counter salt, consume `email_ip`; no recipient is read. */
export const productionEmailGuard: EmailGuardDeps = {
  async consume(rawIp) {
    const b = emailIpBucket(rawIp);
    if (b === null) return; // nothing to key on: no cap, never a failed send
    await consumeBuckets(db(), [b.spec], productionLimiter({ callable: "beforeEmailSent", ip: b.ip, uid: null }));
  },
  log,
};

/** The handler. Only `ipAddress` is in its event type; `data` (the user record and its email) is unreachable. */
export function emailGuardHandler(d: EmailGuardDeps = productionEmailGuard): (event: Pick<AuthBlockingEvent, "ipAddress">) => Promise<void> {
  return async (event) => {
    try {
      await d.consume(event.ipAddress);
    } catch (e) {
      if (e instanceof RejectionError && e.reason === "RATE_LIMITED") throw new HttpsError("resource-exhausted", "LIMIT_REACHED");
      // Fail open: an infrastructure fault must not block every host sign-in.
      safeLog({ event: "email.guard.error" }, d.log);
    }
  };
}

/** LLD 5 section 3.2 and LLD 0 section 11: `us-central1`, both salts, the small host shape. */
export const beforeEmailSent = onBeforeEmailSent(
  { region: REGION, serviceAccount: FN_RUNTIME, memory: "256MiB", cpu: 1, timeoutSeconds: 5, maxInstances: 3, concurrency: 20, secrets: [RATE_LIMIT_HASH_SALT, LOG_HASH_SALT] },
  emailGuardHandler(),
);
