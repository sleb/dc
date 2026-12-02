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
/** `fromLink`: the secret came from a `#k=` fragment, which is stripped only after a definitive answer (LLD 7 section 2.4). */
export async function redeem(_gameId: string, _secret: string, _fromLink: boolean, _deps: RedeemDeps): Promise<RedeemResult> {
  throw new Error("not implemented");
}
