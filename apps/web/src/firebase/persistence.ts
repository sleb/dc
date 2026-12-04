import type { FirebaseApp } from "firebase/app";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";

/** The persistent multi-tab cache of every app (LLD 7 section 10.2). The only `initializeFirestore` call: elsewhere use `getFirestore(app)`. */
export const initPersistence = (app: FirebaseApp): void =>
  void initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
