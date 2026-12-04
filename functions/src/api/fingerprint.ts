import { createHash } from "node:crypto";
import { canonicalJson } from "@dc/contracts";

// The ledger fingerprint (LLD 5 section 6.3, API5, #40): 12 lowercase hex of SHA-256 over the command `type` and a
// canonical serialisation of its payload. A retry that reserialised the same intent (any object key order, an optional
// present as `undefined` or absent) is the same command; a different type, value or array order is not. The value lives
// only in the server-only ledger doc (`meta.fp`) and is never logged; it is deliberately short because it is a
// client-bug detector, not a security boundary.

/** `12 hex` of SHA-256(type + NUL + canonical payload): the value in the ledger's `meta.fp`. */
export function fingerprint(type: string, payload: unknown): string {
  return createHash("sha256").update(type, "utf8").update("\0", "utf8").update(canonicalJson(payload), "utf8").digest("hex").slice(0, 12);
}
