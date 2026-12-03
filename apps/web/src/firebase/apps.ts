import { deleteApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import type { AppCheck } from "firebase/app-check";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";
import { DEFAULT_APP_NAME, gameAppName } from "../session/resolve";
import { initAppCheck } from "./appcheck";
import { readConfig } from "./config";

export type AppsDeps = {
  find(name: string): FirebaseApp | undefined;
  create(name: string): FirebaseApp;
  appCheck(app: FirebaseApp): void;
  firestore(app: FirebaseApp): void;
  delete(app: FirebaseApp): Promise<void>;
  removeNode(id: string): void;
};

const appChecks = new WeakMap<FirebaseApp, AppCheck>();
/** The App Check instance of an app created here, for the probe of section 3.1; undefined in the emulator build. */
export const appCheckOf = (app: FirebaseApp): AppCheck | undefined => appChecks.get(app);

export const realAppsDeps = (): AppsDeps => {
  const config = readConfig(import.meta.env);
  return {
    find: (name) => getApps().find((a) => a.name === name),
    create: (name) => initializeApp(config.firebase, name === DEFAULT_APP_NAME ? undefined : name),
    appCheck: (app) => {
      const check = initAppCheck(app, { appEnv: config.appEnv, recaptchaSiteKey: config.recaptchaSiteKey, debugToken: import.meta.env.VITE_APPCHECK_DEBUG_TOKEN });
      if (check) appChecks.set(app, check);
    },
    firestore: (app) => void initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }),
    delete: deleteApp,
    removeNode: (id) => document.getElementById(id)?.remove(),
  };
};

/** The host session and pre-membership callables (LLD 7 section 3.1). App Check only: no Firestore cache of its own. */
export function defaultApp(deps: AppsDeps = realAppsDeps()): FirebaseApp {
  const found = deps.find(DEFAULT_APP_NAME);
  if (found) return found;
  const app = deps.create(DEFAULT_APP_NAME);
  deps.appCheck(app);
  return app;
}

/** `game-{id}`, created once: App Check BEFORE Auth or Firestore, then the persistent Firestore cache. 5.2 must only `getFirestore(app)`. */
export function gameApp(gameId: string, deps: AppsDeps = realAppsDeps()): FirebaseApp {
  const name = gameAppName(gameId);
  const found = deps.find(name);
  if (found) return found;
  const app = deps.create(name);
  deps.appCheck(app);
  deps.firestore(app);
  return app;
}

export const deleteGameApp = (_gameId: string, _deps: AppsDeps = realAppsDeps()): Promise<void> => Promise.resolve();
