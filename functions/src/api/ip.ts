// Client IP derivation (LLD 5 section 7.2, resolution of conflict 3; LLD 4 conflict 11). Gen2 functions run on Cloud Run
// behind Google's front end, which appends the address it observed to `X-Forwarded-For`: the leftmost entries are
// client-supplied and spoofable, so the last entry (walked back by `TRUSTED_HOPS` for any proxy we later add) is used.
// The address is normalized before it is hashed: it never reaches a document, a log line or a builder (API7/API10).
// A request with no `X-Forwarded-For` entry is unresolved (`null`): gen2's socket address is the front end's, so using it
// would give every caller one hash and a silent mass lockout (section 7.2).
// This is an assumption about the front end: the forged-header staging probe (section 10.5, #42) is what proves it,
// not these tests, which prove the parsing only.

import { defineInt } from "firebase-functions/params";

/** How many proxies of our own sit in front of the function (LLD 0 section 7). 0 means the last header entry is the client. */
export const TRUSTED_HOPS = defineInt("TRUSTED_HOPS", { default: 0 });

/** The slice of a request's headers this module reads (express' `IncomingHttpHeaders` satisfies it). */
export type IpHeaders = Readonly<Record<string, string | string[] | undefined>>;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-f:]+$/;

/** A dotted quad, canonicalized (leading zeros dropped), or null. */
function ipv4(s: string): string | null {
  const m = IPV4.exec(s);
  if (m === null) return null;
  const octets = m.slice(1).map((o) => Number(o));
  return octets.every((o) => o <= 255) ? octets.join(".") : null;
}

/** Eight lowercase hextets, or null. `::` is expanded; more than one `::` or a bad group is not an address. */
function hextets(s: string): string[] | null {
  if (!IPV6.test(s) || (s.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = s.includes("::") ? (s.split("::") as [string, string]) : [s, null];
  const h = head === "" ? [] : head.split(":");
  const t = tail === null || tail === "" ? [] : tail.split(":");
  const fill = 8 - h.length - t.length;
  if (tail !== null && fill < 1) return null;
  const g = tail === null ? h : [...h, ...Array<string>(fill).fill("0"), ...t];
  return g.length === 8 && g.every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? g : null;
}

/**
 * Lowercase, port and brackets stripped, IPv4-mapped addresses to IPv4, IPv6 reduced to its /64 (one subscriber is one
 * key, LLD 5 section 7.3). Null when the value is not an address: the caller then falls back or reports `ip.unresolved`.
 */
export function normalizeIp(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (s === "") return null;
  if (s.startsWith("[")) {
    const close = s.indexOf("]");
    if (close === -1) return null;
    s = s.slice(1, close);
  } else {
    // The one unbracketed form with a port that splits unambiguously: `203.0.113.7:4242`.
    const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(s);
    if (withPort !== null) s = withPort[1] ?? "";
  }
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped !== null) return ipv4(mapped[1] ?? "");
  const v4 = ipv4(s);
  if (v4 !== null) return v4;
  const g = hextets(s);
  if (g === null) return null;
  return `${g.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":")}::`;
}

/**
 * The client's normalized IP, or null. `headers` is the raw request's header map and `hops` the value of `TRUSTED_HOPS`;
 * both are parameters so the parsing is pure and testable (no `req.ip`). No `X-Forwarded-For` entry, or more hops than
 * entries, is unresolved: the socket address is the gen2 front end, never a fallback (section 7.2).
 */
export function clientIp(headers: IpHeaders, hops: number): string | null {
  const raw = headers["x-forwarded-for"];
  const entries = (Array.isArray(raw) ? raw.join(",") : (raw ?? "")).split(",").map((s) => s.trim()).filter((s) => s !== "");
  const index = entries.length - 1 - Math.max(0, Math.floor(hops));
  const value = entries[index] ?? null;
  return value === null ? null : normalizeIp(value);
}
