import { createHash } from "node:crypto";

// The ledger fingerprint (LLD 5 section 6.3, API5, #40): 12 lowercase hex of SHA-256 over the command `type` and a
// canonical serialisation of its payload. A retry that reserialised the same intent (any object key order, an optional
// present as `undefined` or absent) is the same command; a different type, value or array order is not. The value lives
// only in the server-only ledger doc (`meta.fp`) and is never logged; it is deliberately short because it is a
// client-bug detector, not a security boundary.

/** JSON-ish canonical form: sorted object keys, `undefined` object properties dropped, arrays in order. */
export function canonicalJson(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      // The envelope's schemas admit only finite integers; a non-finite value has no JSON form.
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
    }
    default:
      return "null";
  }
}

/** `12 hex` of SHA-256(type + NUL + canonical payload): the value in the ledger's `meta.fp`. */
export function fingerprint(type: string, payload: unknown): string {
  return createHash("sha256").update(type, "utf8").update("\0", "utf8").update(canonicalJson(payload), "utf8").digest("hex").slice(0, 12);
}
