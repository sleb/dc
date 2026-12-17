// The host's email-link courtesy limits and error copy (LLD 7 section 3.3). The server has its own limits.
import type { LazyKey } from "../i18n/lazyCopy";
import { keys, type SafeStorage } from "../lib/storage";

const GAP_MS = 60_000;
const HOUR_MS = 3_600_000;
const PER_HOUR = 5;

function sends(local: SafeStorage, now: number): number[] {
  try {
    const list: unknown = JSON.parse(local.get(keys.hostSends) ?? "[]");
    return Array.isArray(list) ? list.filter((t): t is number => typeof t === "number" && t > now - HOUR_MS) : [];
  } catch {
    return [];
  }
}

/** Whole seconds until another link may be sent from this browser; 0 when one may. */
export function sendWaitSec(local: SafeStorage, now: number): number {
  const recent = sends(local, now);
  const gap = recent.length ? recent.at(-1)! + GAP_MS - now : 0;
  const cap = recent.length >= PER_HOUR ? recent.at(-PER_HOUR)! + HOUR_MS - now : 0;
  return Math.max(0, Math.ceil(Math.max(gap, cap) / 1000));
}

export const recordSend = (local: SafeStorage, now: number): void => local.set(keys.hostSends, JSON.stringify([...sends(local, now), now]));

const COPY: Record<string, LazyKey> = {
  "auth/invalid-email": "auth.invalidEmail",
  "auth/expired-action-code": "auth.badLink",
  "auth/invalid-action-code": "auth.badLink",
  "auth/too-many-requests": "auth.tooMany",
  "auth/network-request-failed": "auth.network",
};
export type AuthErrorKey = LazyKey | "error.generic";
export function authErrorKey(error: unknown): AuthErrorKey {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && Object.hasOwn(COPY, code) ? COPY[code]! : "error.generic";
}
