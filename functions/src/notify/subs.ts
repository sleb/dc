// `clearSeatPush` (LLD 6 sections 2.3 and 2.4, LLD 4 section 6.1; #43): the one push hand-off the identity step owns.
// A reissue calls it after its transaction commits, so the old sessions' devices stop receiving this seat's notices; the
// new sessions re-register. The rest of the push module (register, unregister, prune, fan-out) is M6.
import { db } from "../firebase";

/** The narrow delete a unit test can record without Firestore. */
export interface PushStore {
  delete(path: string): Promise<void>;
}

/** `pushSubs/{uid}_{gameId}` is the one row a seat has (LLD 6 section 2.1); deleting a missing row is a no-op. */
export const clearSeatPushWith =
  (store: PushStore) =>
  async (gameId: string, uid: string): Promise<void> => {
    await store.delete(`pushSubs/${uid}_${gameId}`);
  };

export const clearSeatPush: (gameId: string, uid: string) => Promise<void> = clearSeatPushWith({
  delete: async (path) => {
    await db().doc(path).delete();
  },
});
