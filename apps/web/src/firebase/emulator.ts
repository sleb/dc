// The `--mode emulator` build's wiring (LLD 7 section 3.1). Reached only behind a static `import.meta.env.VITE_APP_ENV`
// gate (firebase/apps.ts), so Vite drops this module from every other build; scripts/web-build.test.ts proves it.
import type { FirebaseApp } from "firebase/app";
import { CustomProvider, initializeAppCheck, type AppCheck } from "firebase/app-check";
import { connectAuthEmulator, type Auth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore, type Firestore } from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, type Functions } from "firebase/functions";
import firebaseConfig from "../../../../firebase.json";
import { authOf } from "./auth";

const HOST = "127.0.0.1";
const EMULATOR_PORTS = firebaseConfig.emulators;
const NEVER = 4_102_444_800; // 2100-01-01, in seconds

const base64url = (value: object): string => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const unsigned = (): string => `${base64url({ alg: "none", typ: "JWT" })}.${base64url({ app_id: "demo-app", sub: "demo-app", iss: "demo", aud: ["demo"], exp: NEVER })}.x`;

/**
 * An unsigned token: the Functions emulator refuses an `enforceAppCheck` callable with no App Check header at all, and
 * only decodes the one it gets. No deployed service accepts it.
 */
export const fakeAppCheckToken: string = /* @__PURE__ */ unsigned();

export type EmulatorDeps = {
  appCheck(app: FirebaseApp, provider: CustomProvider): AppCheck;
  auth(app: FirebaseApp): Auth;
  firestore(app: FirebaseApp): Firestore;
  functions(app: FirebaseApp, region: string): Functions;
  connectAuth(auth: Auth, url: string): void;
  connectFirestore(db: Firestore, host: string, port: number): void;
  connectFunctions(functions: Functions, host: string, port: number): void;
};

const realDeps = (): EmulatorDeps => ({
  appCheck: (app, provider) => initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: false }),
  auth: authOf,
  firestore: getFirestore,
  functions: getFunctions,
  connectAuth: (auth, url) => connectAuthEmulator(auth, url, { disableWarnings: true }),
  connectFirestore: connectFirestoreEmulator,
  connectFunctions: connectFunctionsEmulator,
});

/** Once per app, after its persistent cache is set up and before its first use. Returns the app's App Check. */
export function connectEmulators(app: FirebaseApp, region: string, deps: EmulatorDeps = realDeps()): AppCheck {
  const check = deps.appCheck(app, new CustomProvider({ getToken: async () => ({ token: fakeAppCheckToken, expireTimeMillis: NEVER * 1000 }) }));
  deps.connectAuth(deps.auth(app), `http://${HOST}:${EMULATOR_PORTS.auth.port}`);
  deps.connectFirestore(deps.firestore(app), HOST, EMULATOR_PORTS.firestore.port);
  deps.connectFunctions(deps.functions(app, region), HOST, EMULATOR_PORTS.functions.port);
  return check;
}
