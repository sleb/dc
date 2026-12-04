// Joining a game (LLD 7 sections 6.1 and 7.2). The idempotency key is a credential until the first sign-in (LLD 4, K-C):
// it lives in `sessionStorage` only, from before the first call until the seat is stored or the server refuses.
import type { JoinTarget } from "@dc/contracts";
import { CallError, type CallResponse } from "../firebase/callable";
import { keys, type SafeStorage } from "../lib/storage";
import { parseRejoinLink } from "./boot";
import { codeOf, isOutdated, TRANSIENT } from "./redeem";
import type { SeatRecord } from "./registry";

export type JoinPending = { key: string; target: JoinTarget; displayName: string };
export type JoinResult =
  | { kind: "joined"; gameId: string; playerId: string }
  | { kind: "rejected"; reason: string; detail?: string; retryAfterMs?: number }
  /** No answer: the key is kept, so the next attempt recovers a join that did commit. */
  | { kind: "unconfirmed" }
  | { kind: "blocked"; reason: "outdated" | "appcheck" }
  | { kind: "failed" };
export type JoinDeps = {
  session: SafeStorage;
  uuid(): string;
  join(target: JoinTarget, displayName: string, idempotencyKey: string): Promise<CallResponse<"joinGame">>;
  signIn(gameId: string, customToken: string): Promise<void>;
  putSeat(gameId: string, seat: SeatRecord): Promise<void>;
  remember(gameId: string, displayName: string): Promise<void>;
  /** Makes the game's session a live seat. */
  seated(gameId: string, playerId: string): void;
  /** `navigator.storage.persist()`: non-installed Safari evicts script-writable storage. */
  persist(): void;
  /** False when the App Check probe fails (the probe raises the block itself). */
  appCheckOk(): Promise<boolean>;
  online(): boolean;
  wait(ms: number): Promise<void>;
};

const DELAYS = [1000, 2000, 4000];

export function readPending(session: SafeStorage): JoinPending | null {
  try {
    const p = JSON.parse(session.get(keys.joinPending) ?? "null") as Partial<JoinPending> | null;
    return p && typeof p.key === "string" && typeof p.displayName === "string" && typeof p.target === "object" && p.target !== null ? (p as JoinPending) : null;
  } catch {
    return null;
  }
}

/** The pending key of this attempt (same target and name), or a new one stored before anything is sent. */
function pendingKey(target: JoinTarget, displayName: string, deps: JoinDeps): string {
  const held = readPending(deps.session);
  if (held && held.displayName === displayName && JSON.stringify(held.target) === JSON.stringify(target)) return held.key;
  const key = deps.uuid();
  deps.session.set(keys.joinPending, JSON.stringify({ key, target, displayName } satisfies JoinPending));
  return key;
}

const secretOf = (rejoinUrl: string): string | null => {
  try {
    const url = new URL(rejoinUrl);
    return parseRejoinLink(url.pathname, url.hash)?.secret ?? null;
  } catch {
    return null;
  }
};

/** Never rejects. Transient failures are retried three times with the same key before it answers `unconfirmed`. */
export async function joinGame(target: JoinTarget, displayName: string, deps: JoinDeps): Promise<JoinResult> {
  const key = pendingKey(target, displayName, deps);
  const drop = () => deps.session.remove(keys.joinPending);
  let retriedInternal = false;
  for (let attempt = 0; ; attempt++) {
    let res: CallResponse<"joinGame">;
    try {
      res = await deps.join(target, displayName, key);
      if (res.ok) await deps.signIn(res.gameId, res.customToken);
    } catch (e) {
      const code = codeOf(e);
      if (isOutdated(e)) return { kind: "blocked", reason: "outdated" };
      if (code === "functions/unauthenticated" && !(await deps.appCheckOk())) return { kind: "blocked", reason: "appcheck" };
      if (code === "functions/invalid-argument") return (drop(), { kind: "failed" });
      // `internal` is also how the SDK reports a failed fetch (LLD 7 section 5.2): offline it is transient.
      const internal = code === "functions/internal" || (e instanceof CallError && e.code === "invalid_response");
      const once = internal && deps.online() && !retriedInternal;
      const transient = TRANSIENT.has(code) || (internal && !deps.online()) || once;
      if (!transient) return internal ? { kind: "unconfirmed" } : { kind: "failed" };
      if (once) retriedInternal = true;
      const delay = DELAYS[attempt];
      if (delay === undefined) return { kind: "unconfirmed" };
      await deps.wait(delay);
      continue;
    }
    if (!res.ok) {
      const { reason, detail, retryAfterMs } = res;
      // A rate limit is refused before the join is looked at, so an earlier attempt may still have committed.
      if (reason !== "RATE_LIMITED") drop();
      return { kind: "rejected", reason, ...(detail !== undefined && { detail }), ...(retryAfterMs !== undefined && { retryAfterMs }) };
    }
    const { gameId, playerId } = res;
    const secret = secretOf(res.rejoinUrl);
    // A storage failure never undoes a join (section 6.1); the key then stays for a reload to find.
    const stored = await (secret === null ? Promise.reject(new Error("no secret")) : deps.putSeat(gameId, { secret, playerId }).then(() => deps.remember(gameId, displayName))).then(
      () => true,
      () => false,
    );
    if (stored) drop();
    deps.seated(gameId, playerId);
    deps.persist();
    return { kind: "joined", gameId, playerId };
  }
}
