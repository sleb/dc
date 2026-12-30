import { runTransaction, type DocumentReference, type DocumentSnapshot } from "firebase/firestore";

/** Carries the snapshot out of a transaction that must not commit. */
class AbortAfterRead extends Error {
  constructor(readonly snapshot: DocumentSnapshot) {
    super("server read done; abort the transaction");
  }
}

/**
 * A read that always makes a round trip. Not `getDocFromServer`: while a listener on the document is active, the SDK
 * answers that from the listener's own snapshot (`fromCache: false`) and sends nothing. A transaction `get` is allowed
 * by the rules that allow the document's `get`.
 *
 * The callback throws on purpose: a read-only transaction that resolves commits a `verify` of what it read, which
 * fails with a logged 400 if the document changed in between (the SDK then retries silently). Rejecting with a
 * non-Firestore error commits nothing and is not retried. The value is the one as of the read.
 */
export const serverGet = async (ref: DocumentReference, run: typeof runTransaction = runTransaction): Promise<DocumentSnapshot> => {
  try {
    return await run(ref.firestore, async (tx) => {
      throw new AbortAfterRead(await tx.get(ref));
    });
  } catch (error) {
    if (error instanceof AbortAfterRead) return error.snapshot;
    throw error;
  }
};
