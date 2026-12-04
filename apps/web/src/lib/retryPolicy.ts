// The web client's one retry vocabulary (LLD 7 sections 2.4 and 5.2): which callable failures are transient, what a
// CLIENT_OUTDATED failed-precondition means, the 1 s exponential backoff and the error's wire code. The redeem path and the
// command loop share it so their sets cannot drift.
import { CallError } from "../firebase/callable";

/** Failures worth repeating: the callable's transient codes and the Auth SDK's network failure. */
export const TRANSIENT: ReadonlySet<string> = new Set([
  "functions/aborted",
  "functions/unavailable",
  "functions/deadline-exceeded",
  "auth/network-request-failed",
]);

/** The server's version gate (LLD 5 section 5.1): the client must reload, not retry. */
export const isClientOutdated = (e: unknown): boolean =>
  e instanceof CallError && e.code === "functions/failed-precondition" && (e.details as { reason?: unknown } | undefined)?.reason === "CLIENT_OUTDATED";

/** A thrown value's wire code, or "" when it has none. */
export const codeOf = (e: unknown): string => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");

/** 1 s, 2 s, 4 s, ... capped at 30 s. */
export const backoffMs = (attempt: number): number => Math.min(1000 * 2 ** attempt, 30_000);
