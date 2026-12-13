export type SafeStorage = { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void; keys(): string[] };

// Storage can throw in private windows or be cleared (LLD 7 section 6.1): every access is guarded and reads as empty.
function guarded(pick: () => Storage): SafeStorage {
  return {
    get: (k) => { try { return pick().getItem(k); } catch { return null; } },
    set: (k, v) => { try { pick().setItem(k, v); } catch { /* storage unavailable: render with empty storage */ } },
    remove: (k) => { try { pick().removeItem(k); } catch { /* as above */ } },
    keys: () => { try { return Object.keys(pick()); } catch { return []; } },
  };
}
export const safeLocal = guarded(() => localStorage);
export const safeSession = guarded(() => sessionStorage);

/** One builder per LLD 7 section 6.1 key, so no later step hand-writes a key string. */
export const keys = {
  hostEmail: "dc.hostEmail",
  hostSends: "dc.hostSends",
  theme: "dc.theme",
  reduceMotion: "dc.reduceMotion",
  joinPending: "dc.join.pending",
  draft: (gameId: string) => `dc.draft.${gameId}`,
  votes: (gameId: string) => `dc.votes.${gameId}`,
  selection: (gameId: string, round: number) => `dc.sel.${gameId}.${round}`,
  intent: (gameId: string, slot: string) => `dc.intent.${gameId}.${slot}`,
};

/**
 * WC15: removes one game's local keys and no other game's: `dc.draft.{id}`, `dc.votes.{id}`, `dc.sel.{id}.*` and
 * `dc.intent.{id}.*`. Every removal is guarded; a storage that cannot be listed reads as empty.
 */
export function clearGameLocal(gameId: string, local: Pick<SafeStorage, "remove" | "keys">, session: Pick<SafeStorage, "remove" | "keys"> = local): void {
  const exact = new Set([keys.draft(gameId), keys.votes(gameId)]);
  const prefixes = [`${keys.selection(gameId, 0).slice(0, -1)}`, `dc.intent.${gameId}.`];
  for (const storage of [local, session]) {
    for (const key of storage.keys()) {
      if (exact.has(key) || prefixes.some((prefix) => key.startsWith(prefix))) storage.remove(key);
    }
  }
}
