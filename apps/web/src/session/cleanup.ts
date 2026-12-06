// WC15 (LLD 7 sections 6.1 and 10.2): one game's local state, seat secret, remembered-game entry and Firestore cache.
// Leave, removal, deletion and Gone all run this once the game is final; every step is guarded so one failure never
// leaves the local keys or skips the cache of a shared device.
import { clearGameLocal, type SafeStorage } from "../lib/storage";

export type CleanupDeps = {
  local: Pick<SafeStorage, "remove" | "keys">;
  session: Pick<SafeStorage, "remove" | "keys">;
  /** The stored seat, or undefined when none is remembered. */
  getSeat(gameId: string): Promise<{ secret: string } | undefined>;
  deleteSeat(gameId: string): Promise<void>;
  /** Deletes the seat only while it still holds `secret`; a reissued tab may have stored a newer one (WC15). */
  forgetSeat(gameId: string, secret: string): Promise<void>;
  deleteGame(gameId: string): Promise<void>;
  /** Signs the named game app out, before its cache and app are removed (LLD 7 section 3.3, WC15). */
  signOut(gameId: string): Promise<void>;
  clearCache(gameId: string): Promise<void>;
};

export type CleanupOptions = {
  /** A revoked seat is final for this tab, but another tab may hold the reissued seat on the same device. */
  revoked?: boolean;
  /** The secret this tab's session held when it was revoked. */
  secret?: string;
};

const attempt = async (step: () => Promise<void>): Promise<void> => {
  try {
    await step();
  } catch {
    // A storage, registry or cache failure must not skip the following steps.
  }
};

export async function cleanupGame(gameId: string, deps: CleanupDeps, options: CleanupOptions = {}): Promise<void> {
  clearGameLocal(gameId, deps.local, deps.session);
  const full = async () => {
    await attempt(() => deps.deleteSeat(gameId));
    await attempt(() => deps.deleteGame(gameId));
    await attempt(() => deps.signOut(gameId));
    await attempt(() => deps.clearCache(gameId));
  };
  if (options.revoked === true) {
    // A sole revoked tab still owns WC15. Only a registry holding a different (reissued) secret means another tab is live.
    let seat: { secret: string } | undefined;
    let known = true;
    try {
      seat = await deps.getSeat(gameId);
    } catch {
      known = false; // an unreadable registry cannot prove this seat is ours: keep the shared app and the newer secret
    }
    if (known && (seat === undefined || (options.secret !== undefined && seat.secret === options.secret))) return full();
    // A different secret belongs to another tab: forget only our old one and leave the shared app/cache/record alone.
    if (options.secret !== undefined) await attempt(() => deps.forgetSeat(gameId, options.secret!));
    return;
  }
  return full();
}
