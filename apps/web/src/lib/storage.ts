export type SafeStorage = { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };

// Storage can throw in private windows or be cleared (LLD 7 section 6.1): every access is guarded and reads as empty.
function guarded(pick: () => Storage): SafeStorage {
  return {
    get: (k) => { try { return pick().getItem(k); } catch { return null; } },
    set: (k, v) => { try { pick().setItem(k, v); } catch { /* storage unavailable: render with empty storage */ } },
    remove: (k) => { try { pick().removeItem(k); } catch { /* as above */ } },
  };
}
export const safeLocal = guarded(() => localStorage);
export const safeSession = guarded(() => sessionStorage);

/** One builder per LLD 7 section 6.1 key, so no later step hand-writes a key string. */
export const keys = {
  hostEmail: "dc.hostEmail",
  hostSends: "dc.hostSends",
  theme: "dc.theme",
  joinPending: "dc.join.pending",
  draft: (gameId: string) => `dc.draft.${gameId}`,
  votes: (gameId: string) => `dc.votes.${gameId}`,
  selection: (gameId: string, round: number) => `dc.sel.${gameId}.${round}`,
  intent: (gameId: string, slot: string) => `dc.intent.${gameId}.${slot}`,
};
