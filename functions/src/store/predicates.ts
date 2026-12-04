// The predicates over a game's phase and Store map that the Store and Identity modules share (LLD 3 ST8, section 6.4).
// They accept raw document bodies, so the list mapper and the callable-side identity modules use the same definition.
import type { Phase } from "@dc/contracts";

/** The three phases that still hold a room code (ST8); FINISHED and ENDED release it. */
export const LIVE_PHASES: ReadonlySet<Phase> = new Set<Phase>(["LOBBY", "WRITING", "PLAYING"]);

export const isLivePhase = (phase: Phase | string): boolean => LIVE_PHASES.has(phase as Phase);

/** True only when the document carries a non-null `store.deleting` marker. Total over raw documents. */
export function isDeleting(doc: unknown): boolean {
  if (typeof doc !== "object" || doc === null) return false;
  const store = (doc as { store?: unknown }).store;
  if (typeof store !== "object" || store === null) return false;
  const deleting = (store as { deleting?: unknown }).deleting;
  return deleting !== null && deleting !== undefined;
}
