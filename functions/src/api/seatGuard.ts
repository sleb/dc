// The seat guard (LLD 5 section 4.2 step 5, LLD 4 section 2.2 `assertSeatLive`). #40 ships the refusal half as the real
// default for every game-scoped callable: cross-game, missing doc, `revokedAt`, a uid mismatch, a token `ep` that is not the
// seat's current epoch, and an `authTime` not strictly after `notBefore`. Minting, the join/replay flow, reissue,
// revocation and the `firstSignInAt` stamp stay #42, which extends this file (and adds the stamp, the only write here).
//
// One point read, outside the command transaction (ID3). The guard never reads or writes anything else: the aggregate is
// not touched, so a revoked session is refused before the game is read (ID2), and `firstSignInAt` is untouched (#40's
// ruling). `rejectingGuards` stays exported for the suites that need a guard that admits nothing.

import type { Firestore } from "firebase-admin/firestore";
import type { GameId } from "@dc/contracts";
import type { Principal } from "./principal";
import { reject } from "./reject";

export type Seat = Extract<Principal, { kind: "seat" }>;

/**
 * The wrapper's step 5: throws `NOT_AUTHORIZED` (detail `seat_revoked`) when the seat may not act on this game.
 * LLD 4 section 2.2's signature carries `now`, the wrapper's clock (#38), so the `notBefore`/`auth_time` boundary is
 * testable without a guard reading its own clock.
 */
export type SeatGuard = {
  assertSeatLive(db: Firestore, p: Seat, gameId: GameId, now: number): Promise<void>;
};

/** The fields the guard reads from `games/{gameId}/seats/{playerId}` (LLD 3 section 2.3, LLD 4 section 6.4). */
interface SeatDoc {
  uid?: unknown;
  epoch?: unknown;
  /** Seconds since the epoch; `ceilToSecond(now)` at a reissue or revocation. Required as of #40's guard (fail closed). */
  notBefore?: unknown;
  /** `null` while live, a number once revoked. Required as of #40's guard: absent is *not* live (fail closed). */
  revokedAt?: unknown;
}

const seatPath = (gameId: GameId, playerId: string): string => `games/${gameId}/seats/${playerId}`;

/** The real guard: the six refusals of LLD 4 section 2.2, in the order that reads least. No I/O beyond the one seat read. */
export const liveSeats: SeatGuard = {
  async assertSeatLive(db, p, gameId, _now) {
    // A seat uid is game-scoped; a token for another game is refused before any document is read (ID2).
    if (p.gameId !== gameId) throw reject("NOT_AUTHORIZED");
    const snap = await db.doc(seatPath(gameId, p.playerId)).get();
    const d = snap.data() as SeatDoc | undefined;
    // Fail closed on both time fields, exactly as LLD 4 section 2.2's sketch does: `revokedAt` must be the literal null
    // (an absent or non-number value is a doc written wrong, not a live seat) and `notBefore` must be a number
    // (`!(authTime > notBefore)` is true for a missing or non-number field). Both are written by every seat writer.
    if (
      d === undefined ||
      d.revokedAt !== null ||
      d.uid !== p.uid ||
      d.epoch !== p.ep ||
      !(typeof d.notBefore === "number" && p.authTime > d.notBefore)
    ) {
      throw reject("NOT_AUTHORIZED", "seat_revoked");
    }
  },
};

/** Refuses every seat: kept for the suites that need a guard that admits nothing (and for a rollback lever). */
export const rejectingGuards: SeatGuard = {
  assertSeatLive: () => Promise.reject(reject("NOT_AUTHORIZED", "seat_revoked")),
};

/** The spec default: the real guard for every game-scoped callable (LLD 4 section 2.2's refusal half). */
export const defaultSeatGuard: SeatGuard = liveSeats;
