// WC15 (LLD 7 sections 6.1 and 10.2): one game's local state, seat secret, remembered-game entry and Firestore cache.
// Leave, removal, deletion and Gone all run this once the game is final; every step is guarded so one failure never
// leaves the local keys or skips the cache of a shared device.
import { clearGameLocal, type SafeStorage } from "../lib/storage";

export type CleanupDeps = {
  local: Pick<SafeStorage, "remove" | "keys">;
  session: Pick<SafeStorage, "remove" | "keys">;
  deleteSeat(gameId: string): Promise<void>;
  deleteGame(gameId: string): Promise<void>;
  /** Signs the named game app out, before its cache and app are removed (LLD 7 section 3.3, WC15). */
  signOut(gameId: string): Promise<void>;
  clearCache(gameId: string): Promise<void>;
};

const attempt = async (step: () => Promise<void>): Promise<void> => {
  try {
    await step();
  } catch {
    // A storage, registry or cache failure must not skip the following steps.
  }
};

export async function cleanupGame(gameId: string, deps: CleanupDeps): Promise<void> {
  clearGameLocal(gameId, deps.local, deps.session);
  await attempt(() => deps.deleteSeat(gameId));
  await attempt(() => deps.deleteGame(gameId));
  await attempt(() => deps.signOut(gameId));
  await attempt(() => deps.clearCache(gameId));
}
