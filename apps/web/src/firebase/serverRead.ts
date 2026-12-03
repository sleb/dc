import { runTransaction, type DocumentReference, type DocumentSnapshot } from "firebase/firestore";

/**
 * A read that always makes a round trip. Not `getDocFromServer`: while a listener on the document is active, the SDK
 * answers that from the listener's own snapshot (`fromCache: false`) and sends nothing. A transaction `get` is allowed
 * by the rules that allow the document's `get`.
 */
export const serverGet = (ref: DocumentReference, run: typeof runTransaction = runTransaction): Promise<DocumentSnapshot> =>
  run(ref.firestore, (tx) => tx.get(ref));
