import { getToken } from "firebase/app-check";
import { signInWithCustomToken } from "firebase/auth";
import { doc, getDocFromServer, getFirestore } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import type { FirebaseApp } from "firebase/app";
import { probeAppCheck } from "../app/blocked";
import { appCheckOf, gameApp, defaultApp } from "../firebase/apps";
import { authOf } from "../firebase/auth";
import { callCallable } from "../firebase/callable";
import { readConfig } from "../firebase/config";
import { idbKv } from "../lib/kv";
import { getPendingRejoin, clearPendingRejoin } from "./boot";
import { redeem, type RedeemDeps } from "./redeem";
import { createRegistry, type Registry } from "./registry";
import type { ProbeDeps } from "./seatProbe";
import type { SessionDeps } from "./sessionStore";

// The only module here that touches IndexedDB, Firebase Auth and the callables for a session. Unit tests inject fakes
// instead; the first proof of this wiring is the 5.4 end-to-end flow (real IndexedDB, Auth, `rejoin` and rules).
let registry: Registry | undefined;
export const getRegistry = (): Registry => (registry ??= createRegistry(idbKv("seats"), idbKv("games")));

// 35 s: longer than the function's 30 s, so the server's typed answer wins the race (LLD 5 section 6.4).
const realCall = (app: FirebaseApp) => ({
  call: async (name: string, payload: unknown) =>
    (await httpsCallable(getFunctions(app, readConfig(import.meta.env).functionsRegion), name, { timeout: 35_000 })(payload)).data,
});
/** The command client of 5.3 wraps this, never `httpsCallable` directly. */
export const callOn = <N extends Parameters<typeof callCallable>[0]>(app: FirebaseApp, name: N, req: Parameters<typeof callCallable<N>>[1]) => callCallable(name, req, realCall(app));

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => (clearTimeout(timer), window.removeEventListener("online", done), resolve());
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
  });

const redeemDeps = (): RedeemDeps => ({
  rejoin: (gameId, secret) => callOn(gameApp(gameId), "rejoin", { gameId, secret }),
  signIn: async (gameId, token) => void (await signInWithCustomToken(authOf(gameApp(gameId)), token)),
  putSeat: (gameId, seat) => getRegistry().putSeat(gameId, seat),
  rememberSeat: async (gameId) => {
    const known = await getRegistry().getGame(gameId);
    const fresh = { lastOpenedAt: Date.now(), lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 };
    await getRegistry().putGame(gameId, { ...fresh, ...known, role: "seat" });
  },
  deleteSeat: (gameId, secret) => getRegistry().forgetSecret(gameId, secret),
  appCheckOk: async (gameId) => {
    const check = appCheckOf(gameApp(gameId));
    return check ? probeAppCheck(() => getToken(check)) : true;
  },
  online: () => navigator.onLine,
  strip: (gameId) => window.history.replaceState(null, "", `/g/${gameId}`),
  clearPending: clearPendingRejoin,
  wait,
});

export const realSessionDeps = (): SessionDeps => ({
  getPending: getPendingRejoin,
  redeem: (gameId, secret, fromLink) => redeem(gameId, secret, fromLink, redeemDeps()),
  async facts(gameId) {
    const [game, host] = [authOf(gameApp(gameId)), authOf(defaultApp())];
    await Promise.all([game.authStateReady(), host.authStateReady()]);
    // Blocked or broken IndexedDB reads as "nothing stored" (section 6.1), never as a stuck session.
    const [record, seat] = await Promise.all([getRegistry().getGame(gameId).catch(() => undefined), getRegistry().getSeat(gameId).catch(() => undefined)]);
    return {
      gameUserUid: game.currentUser?.uid ?? null,
      gameUserAnonymous: game.currentUser?.isAnonymous ?? false,
      hostSignedIn: host.currentUser !== null && !host.currentUser.isAnonymous,
      registryRole: record?.role ?? null,
      storedSecret: seat?.secret ?? null,
      hostViewDocExists: async () => {
        try {
          return (await getDocFromServer(doc(getFirestore(defaultApp()), "games", gameId, "views", host.currentUser?.uid ?? "-"))).exists();
        } catch {
          return false;
        }
      },
    };
  },
});

/** For `watchSeat` (5.2 attaches it once a seat session is live). */
export const realProbeDeps = (): ProbeDeps => ({
  forceRefresh: (appName) => {
    const user = authOf(gameApp(appName.replace(/^game-/, ""))).currentUser;
    return user ? user.getIdToken(true) : Promise.reject(Object.assign(new Error("no user"), { code: "auth/user-not-found" }));
  },
  onVisible: (cb) => {
    const h = () => document.visibilityState === "visible" && cb();
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  },
  onOnline: (cb) => (window.addEventListener("online", cb), () => window.removeEventListener("online", cb)),
});
