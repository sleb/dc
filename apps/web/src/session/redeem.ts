import type { RejoinResponse } from "@dc/contracts";
import type { SeatRecord } from "./registry";
export type RedeemResult = { kind: "seat"; playerId: string } | { kind: "notFound" } | { kind: "rateLimited"; retryAfterSec: number };
export type RedeemDeps = {
  rejoin(gameId: string, secret: string): Promise<RejoinResponse>;
  signIn(gameId: string, customToken: string): Promise<void>;
  putSeat(gameId: string, seat: SeatRecord): Promise<void>;
  strip(gameId: string): void;
  clearPending(): void;
  wait(ms: number): Promise<void>;
};

/**
 * `rejoin` through the game's app (LLD 7 section 2.4). `fromLink`: the secret came from a `#k=` fragment, which is stripped
 * and the module variable cleared only after a definitive answer and, on success, after sign-in and persisting the seat.
 * Transient failures (a throw) keep both and retry with exponential backoff (1 s, 2 s, ... capped at 30 s).
 */
export async function redeem(gameId: string, secret: string, fromLink: boolean, deps: RedeemDeps): Promise<RedeemResult> {
  const done = (r: RedeemResult): RedeemResult => {
    if (fromLink) (deps.strip(gameId), deps.clearPending());
    return r;
  };
  for (let attempt = 0; ; attempt++) {
    let res: RejoinResponse;
    try {
      res = await deps.rejoin(gameId, secret);
      if (res.ok) {
        await deps.signIn(gameId, res.customToken);
        await deps.putSeat(gameId, { secret, playerId: res.playerId });
      }
    } catch {
      await deps.wait(Math.min(1000 * 2 ** attempt, 30_000));
      continue;
    }
    if (res.ok) return done({ kind: "seat", playerId: res.playerId });
    if (res.reason === "RATE_LIMITED") return done({ kind: "rateLimited", retryAfterSec: Math.ceil((res.retryAfterMs ?? 0) / 1000) });
    return done({ kind: "notFound" });
  }
}
