import { runTransaction, type DocumentReference, type DocumentSnapshot } from "firebase/firestore";

export const serverGet = (_ref: DocumentReference, _run: typeof runTransaction = runTransaction): Promise<DocumentSnapshot> =>
  Promise.reject(new Error("not built"));
