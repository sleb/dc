// Snapshot helpers shared by the Store's transactions (createGame, runCommand, rebuildViews) and the planner. `dataOf`
// keeps the caller's document type, so a missing document is a `null` the caller must handle.
import type { DocumentSnapshot } from "firebase-admin/firestore";

export const dataOf = <T>(s: DocumentSnapshot): T | null => (s.exists ? (s.data() as T) : null);

/** The write-side cast: an object as its Firestore document body. */
export const asData = (x: object): Record<string, unknown> => x as Record<string, unknown>;
