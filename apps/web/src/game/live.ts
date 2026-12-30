// The only data-layer module that touches Firestore, Auth, App Check, timers and the window; `session/live.ts` is its
// session counterpart. Unit tests inject fakes instead; the end-to-end specs in `e2e/` are what prove this wiring.
import { getToken } from "firebase/app-check";
import { getApps } from "firebase/app";
import { signOut } from "firebase/auth";
import { clearIndexedDbPersistence, collection, doc, getFirestore, onSnapshot, orderBy, query, terminate, type DocumentSnapshot } from "firebase/firestore";
import { appCheckOf, defaultApp, deleteGameApp, gameApp } from "../firebase/apps";
import { authOf } from "../firebase/auth";
import { safeLocal, safeSession } from "../lib/storage";
import { serverGet } from "../firebase/serverRead";
import { callOn, getRegistry, realProbeDeps } from "../session/live";
import { cleanupGame } from "../session/cleanup";
import { DEFAULT_APP_NAME, gameAppName } from "../session/resolve";
import type { GameDeps, Snap } from "./GameSession";

const appFor = (appName: string) => (appName === DEFAULT_APP_NAME ? defaultApp() : gameApp(appName.replace(/^game-/, "")));
const ref = (appName: string, path: string) => doc(getFirestore(appFor(appName)), path);
const toSnap = (s: DocumentSnapshot): Snap => ({ exists: s.exists(), data: s.data(), fromCache: s.metadata.fromCache });

/**
 * WC15: the named game app's Auth user, before its cache is cleared. A shared device must not restore the previous
 * seat when the named app is recreated. The default app is untouched: a host's session is not a seat.
 */
async function signOutGame(gameId: string): Promise<void> {
  const app = getApps().find((a) => a.name === gameAppName(gameId));
  if (!app) return;
  await signOut(authOf(app));
}

/**
 * WC15: the named game app's cache, after its session is final. The default app is deliberately untouched: a host's
 * cache covers every game they host, and no step can clear one game's rows out of it.
 */
async function clearGameCache(gameId: string): Promise<void> {
  const app = getApps().find((a) => a.name === gameAppName(gameId));
  if (!app) return;
  const db = getFirestore(app);
  await terminate(db);
  await clearIndexedDbPersistence(db);
  await deleteGameApp(gameId);
}

export const realGameDeps = (): GameDeps => ({
  async uid(appName) {
    const auth = authOf(appFor(appName));
    await auth.authStateReady();
    return auth.currentUser?.uid ?? null;
  },
  listen: (appName, path, next, error) => onSnapshot(ref(appName, path), { includeMetadataChanges: true }, (s) => next(toSnap(s)), error),
  listenRounds: (appName, gameId, next, error) =>
    onSnapshot(
      query(collection(getFirestore(appFor(appName)), `games/${gameId}/rounds`), orderBy("round")),
      (s) => next({ docs: s.docs.map((d) => ({ exists: d.exists(), data: d.data(), fromCache: d.metadata.fromCache })), fromCache: s.metadata.fromCache }),
      error,
    ),
  read: async (appName, path) => toSnap(await serverGet(ref(appName, path))),
  async appCheckToken(appName) {
    const check = appCheckOf(appFor(appName));
    if (check) await getToken(check);
  },
  probe: realProbeDeps(),
  after(ms, cb) {
    const timer = setTimeout(cb, ms);
    return () => clearTimeout(timer);
  },
  visible: () => document.visibilityState === "visible",
  online: () => navigator.onLine,
  on(event, cb) {
    const [target, type] = event === "visibility" ? [document, "visibilitychange"] : [window, event];
    target.addEventListener(type, cb);
    return () => target.removeEventListener(type, cb);
  },
  dropApp: (gameId) => deleteGameApp(gameId),
  cleanup: (gameId, options) =>
    cleanupGame(gameId, {
      local: safeLocal,
      session: safeSession,
      getSeat: (id) => getRegistry().getSeat(id),
      deleteSeat: (id) => getRegistry().deleteSeat(id),
      forgetSeat: (id, secret) => getRegistry().forgetSecret(id, secret),
      deleteGame: (id) => getRegistry().deleteGame(id),
      signOut: signOutGame,
      clearCache: clearGameCache,
    }, options),
  command: (appName, request) => callOn(appFor(appName), "command", request),
  saveCard: (appName, request) => callOn(appFor(appName), "saveCard", request),
  async refreshTokens(appName) {
    const app = appFor(appName);
    const check = appCheckOf(app);
    // Both, even if one fails fast: the retry must not leave before the other has finished.
    await Promise.allSettled([check && getToken(check, true), authOf(app).currentUser?.getIdToken(true)]);
  },
  uuid: () => crypto.randomUUID(),
  random: Math.random,
  now: Date.now,
  session: safeSession,
});
