// The seat guard (LLD 5 section 4.2 step 5, LLD 4 section 2.2 `assertSeatLive`). #40 shipped the refusal half as the real
// default for every game-scoped callable: cross-game, missing doc, `revokedAt`, a uid mismatch, a token `ep` that is not the
// seat's current epoch, and an `authTime` not strictly after `notBefore`. #42 adds the `firstSignInAt` stamp, the only write
// here (null only; a lost write is logged as `seat.stamp.error`, never thrown). Reissue and revocation stay 4.6.
//
// One point read plus at most one stamp, outside the command transaction (ID3, ID19). The aggregate is not touched, so a
// revoked session is refused before the game is read (ID2). `rejectingGuards` stays exported for the suites that need a
// guard that admits nothing.

import type { Firestore } from "firebase-admin/firestore";
import type { GameId } from "@dc/contracts";
import { safeLog } from "../log";
import { seatPath } from "../store/refs";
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
  /** `null` or absent until the first seat call; a number afterwards (K-C, ID19). */
  firstSignInAt?: unknown;
}

/** The real guard: the six refusals of LLD 4 section 2.2, then the one write 4.5 owns. */
export const liveSeats: SeatGuard = {
  async assertSeatLive(db, p, gameId, now) {
    // A seat uid is game-scoped; a token for another game is refused before any document is read (ID2).
    if (p.gameId !== gameId) throw reject("NOT_AUTHORIZED");
    const ref = db.doc(seatPath(gameId, p.playerId));
    const snap = await ref.get();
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
    // The first live resolution ends the join-key replay window (K-C, ID19) when the field is literally null. An absent
    // field is left alone: the replay refuses it (fail closed), so a partial writer cannot re-open the window. The write
    // is outside the transaction; two concurrent first calls may both write a non-null stamp and the later one wins, which
    // is benign because any non-null value ends the window. A failed write is logged, not thrown: the seat is live either
    // way, but a stamp that always fails leaves the key a credential, so the line is what makes that visible.
    if (d.firstSignInAt === null) {
      await ref.update({ firstSignInAt: now }).catch(() => {
        safeLog({ event: "seat.stamp.error", gameId, playerId: p.playerId });
      });
    }
  },
};

/** Refuses every seat: kept for the suites that need a guard that admits nothing (and for a rollback lever). */
export const rejectingGuards: SeatGuard = {
  assertSeatLive: () => Promise.reject(reject("NOT_AUTHORIZED", "seat_revoked")),
};

/** The spec default: the real guard for every game-scoped callable (LLD 4 section 2.2's refusal half). */
export const defaultSeatGuard: SeatGuard = liveSeats;
