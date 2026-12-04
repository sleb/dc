import { deleteApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import type { AppCheck } from "firebase/app-check";
import { DEFAULT_APP_NAME, gameAppName } from "../session/resolve";
import { initAppCheck } from "./appcheck";
import { readConfig } from "./config";
import { connectEmulators } from "./emulator";
import { initPersistence } from "./persistence";

export type AppsDeps = {
  find(name: string): FirebaseApp | undefined;
  create(name: string): FirebaseApp;
  appCheck(app: FirebaseApp): void;
  firestore(app: FirebaseApp): void;
  /** The emulator build only: points the new app at the emulators (and gives it its fake App Check). */
  connect(app: FirebaseApp): void;
  delete(app: FirebaseApp): Promise<void>;
  removeNode(id: string): void;
};

const appChecks = new WeakMap<FirebaseApp, AppCheck>();
/** The App Check instance of an app created here, for the probe of section 3.1. */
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
    firestore: initPersistence,
    connect: (app) => {
      // Static: Vite replaces the variable, so every other build drops the call and the whole module.
      if (import.meta.env.VITE_APP_ENV === "emulator") appChecks.set(app, connectEmulators(app, config.functionsRegion));
    },
    delete: deleteApp,
    removeNode: (id) => document.getElementById(id)?.remove(),
  };
};

/** A named app, created once: App Check BEFORE Auth or Firestore, then the persistent Firestore cache. */
function appNamed(name: string, deps: AppsDeps): FirebaseApp {
  const found = deps.find(name);
  if (found) return found;
  const app = deps.create(name);
  deps.appCheck(app);
  deps.firestore(app);
  deps.connect(app);
  return app;
}

/** The host session and pre-membership callables (LLD 7 section 3.1): App Check, then the persistent cache. */
export function defaultApp(deps: AppsDeps = realAppsDeps()): FirebaseApp {
  return appNamed(DEFAULT_APP_NAME, deps);
}

/** `game-{id}`, created once: App Check BEFORE Auth or Firestore, then the persistent Firestore cache. */
export function gameApp(gameId: string, deps: AppsDeps = realAppsDeps()): FirebaseApp {
  return appNamed(gameAppName(gameId), deps);
}

/**
 * Deletes `game-{id}` if it exists (the default app is never touched); Auth state stays in IndexedDB. App Check leaves its
 * `fire_app_check_{name}` div behind, and a re-created app would add a second with the same id, so it is removed here.
 */
export async function deleteGameApp(gameId: string, deps: AppsDeps = realAppsDeps()): Promise<void> {
  const app = deps.find(gameAppName(gameId));
  if (!app) return;
  appChecks.delete(app);
  const deleted = deps.delete(app);
  deps.removeNode(`fire_app_check_${app.name}`); // before awaiting: a re-created app must not lose its own
  await deleted;
}
