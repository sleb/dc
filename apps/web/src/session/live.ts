import { getToken } from "firebase/app-check";
import { signInWithCustomToken } from "firebase/auth";
import { doc, getDoc, getDocFromServer, getFirestore } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import type { FirebaseApp } from "firebase/app";
import { probeAppCheck } from "../app/blocked";
import { raiseSv } from "../app/version";
import { appCheckOf, gameApp, defaultApp } from "../firebase/apps";
import { authOf } from "../firebase/auth";
import { callCallable } from "../firebase/callable";
import { readConfig } from "../firebase/config";
import { viewPath } from "../game/paths";
import { idbKv } from "../lib/kv";
import { safeSession } from "../lib/storage";
import { getPendingRejoin, clearPendingRejoin } from "./boot";
import type { JoinDeps } from "./join";
import { redeem, type RedeemDeps } from "./redeem";
import { createRegistry, type Registry } from "./registry";
import { resolveSession, type Facts } from "./resolve";
import type { ProbeDeps } from "./seatProbe";
import { seatName } from "./seatName";
import { askSwitch, markSeated, type SessionDeps } from "./sessionStore";

// The only module here that touches IndexedDB, Firebase Auth and the callables for a session. Unit tests inject fakes
// instead; the end-to-end specs in `e2e/` are what prove this wiring (real IndexedDB, Auth, `rejoin` and rules).
let registry: Registry | undefined;
export const getRegistry = (): Registry => (registry ??= createRegistry(idbKv("seats"), idbKv("games")));

// 35 s: longer than the function's 30 s, so the server's typed answer wins the race (LLD 5 section 6.4).
const realCall = (app: FirebaseApp) => ({
  call: async (name: string, payload: unknown) =>
    (await httpsCallable(getFunctions(app, readConfig(import.meta.env).functionsRegion), name, { timeout: 35_000 })(payload)).data,
  onVersion: raiseSv,
});
/** The command client of 5.3 wraps this, never `httpsCallable` directly. */
export const callOn = <N extends Parameters<typeof callCallable>[0]>(app: FirebaseApp, name: N, req: Parameters<typeof callCallable<N>>[1]) => callCallable(name, req, realCall(app));

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => (clearTimeout(timer), window.removeEventListener("online", done), resolve());
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
  });

const signInSeat = async (gameId: string, token: string): Promise<void> => void (await signInWithCustomToken(authOf(gameApp(gameId)), token));
export const appCheckOk = async (app: FirebaseApp): Promise<boolean> => {
  const check = appCheckOf(app);
  return check ? probeAppCheck(() => getToken(check)) : true;
};

/** The name in "This device is signed in as {name} in this game": one read of that seat's own view. */
const seatNameOf = (gameId: string, playerId: string): Promise<string | null> =>
  seatName(playerId, async () => (await getDoc(doc(getFirestore(gameApp(gameId)), viewPath(gameId, `seat:${gameId}:${playerId}`)))).data(), wait);

/** What the session resolver knows, gathered once (LLD 7 section 3.2); only `hostViewDocExists` may be slow. */
async function sessionFacts(gameId: string): Promise<Facts> {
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
        return (await getDocFromServer(doc(getFirestore(defaultApp()), viewPath(gameId, host.currentUser?.uid ?? "-")))).exists();
      } catch {
        return false;
      }
    },
  };
}

/** `joinGame` is a pre-membership call, so it goes through the default app (LLD 7 section 3.1); the seat signs in on its own. */
export const realJoinDeps = (): JoinDeps => ({
  session: safeSession,
  uuid: () => crypto.randomUUID(),
  join: (target, displayName, idempotencyKey) => callOn(defaultApp(), "joinGame", { target, displayName, idempotencyKey }),
  signIn: signInSeat,
  putSeat: (gameId, seat) => getRegistry().putSeat(gameId, seat),
  remember: (gameId, name) => remember(gameId, "seat", name),
  seated: markSeated,
  persist: () => void navigator.storage?.persist?.().catch(() => {}),
  appCheckOk: () => appCheckOk(defaultApp()),
  online: () => navigator.onLine,
  wait,
  held: async (gameId) => {
    const r = await resolveSession(gameId, await sessionFacts(gameId));
    if (r.kind === "seat") return { kind: "seat", playerId: r.playerId, name: await seatNameOf(gameId, r.playerId) };
    if (r.kind === "recover") {
      const seat = await getRegistry().getSeat(gameId).catch(() => undefined);
      return seat ? { kind: "seat", playerId: seat.playerId, name: await seatNameOf(gameId, seat.playerId) } : null;
    }
    return r.kind === "host" ? { kind: "host" } : null;
  },
  confirmSwitch: (gameId, name) => askSwitch(gameId, name),
});

/** Marks a game as one this device holds a seat in, or hosts; what is already remembered about it stays. */
export async function remember(gameId: string, role: "seat" | "host", name?: string): Promise<void> {
  const known = await getRegistry().getGame(gameId);
  const fresh = { lastOpenedAt: Date.now(), lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 };
  await getRegistry().putGame(gameId, { ...fresh, ...known, role, lastOpenedAt: Date.now(), ...(name !== undefined && { name }) });
}

const redeemDeps = (): RedeemDeps => ({
  rejoin: (gameId, secret) => callOn(gameApp(gameId), "rejoin", { gameId, secret }),
  signIn: signInSeat,
  currentPlayer: async (gameId) => {
    const auth = authOf(gameApp(gameId));
    await auth.authStateReady();
    const uid = auth.currentUser?.uid ?? "";
    const prefix = `seat:${gameId}:`;
    return uid.startsWith(prefix) ? uid.slice(prefix.length) : null;
  },
  confirmSwitch: async (gameId, playerId) => askSwitch(gameId, await seatNameOf(gameId, playerId)),
  putSeat: (gameId, seat) => getRegistry().putSeat(gameId, seat),
  rememberSeat: async (gameId, playerId) => remember(gameId, "seat", (await seatNameOf(gameId, playerId)) ?? ""),
  deleteSeat: (gameId, secret) => getRegistry().forgetSecret(gameId, secret),
  appCheckOk: (gameId) => appCheckOk(gameApp(gameId)),
  online: () => navigator.onLine,
  strip: (gameId) => window.history.replaceState(null, "", `/g/${gameId}`),
  clearPending: clearPendingRejoin,
  wait,
});

export const realSessionDeps = (): SessionDeps => ({
  getPending: getPendingRejoin,
  redeem: (gameId, secret, fromLink) => redeem(gameId, secret, fromLink, redeemDeps()),
  facts: sessionFacts,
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
