import type { FirebaseApp } from "firebase/app";
import { browserLocalPersistence, browserSessionPersistence, indexedDBLocalPersistence, initializeAuth, type Auth } from "firebase/auth";

const made = new WeakMap<FirebaseApp, Auth>();

/**
 * The only way to an app's Auth (LLD 7 section 3.1). `getAuth` with the same persistence order, minus the popup and
 * redirect resolver, which this app never uses and which would sit in the entry bundle.
 */
export function authOf(app: FirebaseApp, init: typeof initializeAuth = initializeAuth): Auth {
  let auth = made.get(app);
  if (!auth) made.set(app, (auth = init(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] })));
  return auth;
}
