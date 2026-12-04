import { CallError, type CallResponse } from "../firebase/callable";
import type { SeatRecord } from "./registry";
export type RedeemResult =
  | { kind: "seat"; playerId: string }
  | { kind: "notFound" }
  | { kind: "rateLimited"; retryAfterSec: number }
  | { kind: "blocked"; reason: "outdated" | "appcheck" }
  | { kind: "failed" };
export type RedeemDeps = {
  rejoin(gameId: string, secret: string): Promise<CallResponse<"rejoin">>;
  signIn(gameId: string, customToken: string): Promise<void>;
  putSeat(gameId: string, seat: SeatRecord): Promise<void>;
  /** Marks the game as one this device holds a seat in, with the name of the player it signed in as. */
  rememberSeat(gameId: string, playerId: string): Promise<void>;
  /** Drops the stored secret only while it is still `secret`: another tab may have stored a newer one. */
  deleteSeat(gameId: string, secret: string): Promise<void>;
  /** False when the App Check probe fails (the probe raises the block itself). */
  appCheckOk(gameId: string): Promise<boolean>;
  online(): boolean;
  /** The player this device's game app is signed in as, if it holds a seat of this game. */
  currentPlayer(gameId: string): Promise<string | null>;
  /** "Switch to this link?" (LLD 7 section 2.4 step 2). */
  confirmSwitch(gameId: string, currentPlayerId: string): Promise<boolean>;
  strip(gameId: string): void;
  clearPending(): void;
  wait(ms: number): Promise<void>;
};

export const TRANSIENT = new Set(["functions/unavailable", "functions/deadline-exceeded", "functions/aborted", "auth/network-request-failed"]);
export const codeOf = (e: unknown): string => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
export const isOutdated = (e: unknown): boolean =>
  e instanceof CallError && e.code === "functions/failed-precondition" && (e.details as { reason?: unknown } | undefined)?.reason === "CLIENT_OUTDATED";
/** A storage failure never undoes or repeats a definitive answer (LLD 7 section 6.1: storage renders as empty). */
const bestEffort = (op: () => Promise<void>): Promise<boolean> =>
  op().then(
    () => true,
    () => false,
  );

/**
 * `rejoin` through the game's app (LLD 7 section 2.4). `fromLink`: the secret came from a `#k=` fragment, which is stripped
 * and the module variable cleared only after a definitive answer and, on success, after sign-in. Only transient failures
 * retry, with exponential backoff (1 s, 2 s, ... capped at 30 s); `blocked` and `failed` keep the fragment for a reload, as
 * does a success that could not be stored: the link may then be the only copy of the secret on the device. A link for a
 * different player than the seat this device holds is used only after the user says so; refused, it is discarded.
 */
export async function redeem(gameId: string, secret: string, fromLink: boolean, deps: RedeemDeps): Promise<RedeemResult> {
  const done = (r: RedeemResult): RedeemResult => {
    if (fromLink) (deps.strip(gameId), deps.clearPending());
    return r;
  };
  let retriedOnce = false;
  let switchAccepted = false;
  for (let attempt = 0; ; attempt++) {
    let res: CallResponse<"rejoin">;
    try {
      res = await deps.rejoin(gameId, secret);
      if (res.ok && !switchAccepted) {
        const current = await deps.currentPlayer(gameId).catch(() => null);
        if (current !== null && current !== res.playerId) {
          if (!(await deps.confirmSwitch(gameId, current))) return done({ kind: "seat", playerId: current });
          switchAccepted = true;
        }
      }
      if (res.ok) await deps.signIn(gameId, res.customToken);
    } catch (e) {
      const code = codeOf(e);
      if (isOutdated(e)) return { kind: "blocked", reason: "outdated" };
      if (code === "functions/unauthenticated" && !(await deps.appCheckOk(gameId))) return { kind: "blocked", reason: "appcheck" };
      // `internal` is also how the SDK reports a failed fetch (LLD 7 section 5.2).
      const once = code === "functions/unauthenticated" || (code === "functions/internal" && deps.online());
      const retry = TRANSIENT.has(code) || (code === "functions/internal" && !deps.online()) || (once && !retriedOnce);
      if (!retry) return { kind: "failed" };
      if (once) retriedOnce = true;
      await deps.wait(Math.min(1000 * 2 ** attempt, 30_000));
      continue;
    }
    if (res.ok) {
      const { playerId } = res;
      const stored = await bestEffort(() => deps.putSeat(gameId, { secret, playerId }));
      const remembered = await bestEffort(() => deps.rememberSeat(gameId, playerId));
      const seat: RedeemResult = { kind: "seat", playerId };
      return stored && remembered ? done(seat) : seat;
    }
    if (res.reason === "RATE_LIMITED") return done({ kind: "rateLimited", retryAfterSec: Math.ceil((res.retryAfterMs ?? 0) / 1000) });
    if (!fromLink) await bestEffort(() => deps.deleteSeat(gameId, secret));
    return done({ kind: "notFound" });
  }
}
