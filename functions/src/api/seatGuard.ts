// The seat guard (LLD 5 section 4.2 step 5, LLD 4 section 2.2 `assertSeatLive`). This is a STUB: `#41`/`#42` own the real
// rules (the `seats/{playerId}` read, the epoch and `authTime > notBefore` checks, the `firstSignInAt` stamp) and replace
// this file. The stub refuses every seat, so nothing that ships in #38 trusts a seat without a live check.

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

/** Refuses every seat: an honest stub that cannot let a stale seat through. */
export const rejectingGuards: SeatGuard = {
  assertSeatLive: () => Promise.reject(reject("NOT_AUTHORIZED", "seat_revoked")),
};

/**
 * The spec default: no seat-admitting guard is trusted yet. A spec without a `gameIdOf` never calls it (there is no game
 * to check the seat against); a spec with one refuses every seat until #41/#42 inject the real rules.
 */
export const defaultSeatGuard: SeatGuard = rejectingGuards;
