// `purgeSeats` (LLD 4 section 6.3; #43): the real Identity half of the deleteGame cascade. It deletes exactly the seat
// uids of one game, never the host and never another game's seat (ID9), dedupes, chunks at the Admin SDK's 1,000-user
// limit, and throws after every chunk has run if any deletion failed so the cascade stage retries. Unknown uids are
// success; a second run deletes nothing; a fault in the log sink never changes the stage's outcome.
import { getAuth } from "firebase-admin/auth";
import type { GameId } from "@dc/contracts";
import { log, safeLog } from "../log";
import type { LogFields } from "../log";
import type { IdentityPort } from "../store/types";

/** The Admin SDK's `deleteUsers` cap. One call suffices at the 50-join cap; the loop makes it irrelevant. */
export const PURGE_CHUNK = 1000;

/** `seat:{gameId}:{playerId}` with this game's id already checked by the prefix; the regex rejects malformed tails. */
const SEAT_UID = /^seat:[A-Za-z0-9]{20}:p_[a-z2-7]{8}$/;

export class IdentityPurgeError extends Error {
  constructor(
    readonly gameId: GameId,
    readonly failed: number,
  ) {
    super(`purgeSeats: ${failed} Auth deletions failed for ${gameId}`);
    this.name = "IdentityPurgeError";
  }
}

export interface PurgeAuth {
  deleteUsers(uids: string[]): Promise<{ failureCount: number; successCount: number }>;
}

export type PurgeLog = (fields: LogFields) => void;

/**
 * The port factory. `auth` and the log sink are injected so the filter, chunking and failure path are a unit table; the
 * production export below is the same function with the Admin Auth instance. Every line goes through `safeLog`, so only
 * `failureCount` decides whether the stage retries: logging is observability, never control flow (LLD 5 9).
 */
export function purgeSeatsWith(auth: PurgeAuth, logLine: PurgeLog = log, chunk = PURGE_CHUNK): IdentityPort["purgeSeats"] {
  return async ({ gameId, uids }) => {
    const prefix = `seat:${gameId}:`;
    const targets = [...new Set(uids)].filter((u) => u.startsWith(prefix) && SEAT_UID.test(u));
    let failed = 0;
    for (let i = 0; i < targets.length; i += chunk) {
      const r = await auth.deleteUsers(targets.slice(i, i + chunk));
      failed += r.failureCount;
      if (r.failureCount > 0) safeLog({ event: "auth.purge.partial", gameId, failed: r.failureCount }, logLine);
    }
    if (failed > 0) throw new IdentityPurgeError(gameId, failed);
    return { requested: uids.length, deleted: targets.length };
  };
}

export const purgeSeats: IdentityPort["purgeSeats"] = (i) => purgeSeatsWith(getAuth())(i);
