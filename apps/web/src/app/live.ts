// The real bindings of `Services`: the only place the screens' effects reach Auth, the callables, IndexedDB and the browser.
import { isSignInWithEmailLink, onAuthStateChanged, sendSignInLinkToEmail, signInWithEmailLink } from "firebase/auth";
import { defaultApp } from "../firebase/apps";
import { authOf } from "../firebase/auth";
import { safeLocal, safeSession } from "../lib/storage";
import { callOn, getRegistry, realJoinDeps, realSessionDeps, remember } from "../session/live";
import { restartableSessions, restartSession, sessionStore } from "../session/sessionStore";
import type { Services } from "./services";

const hostAuth = () => authOf(defaultApp());

export const realServices = (): Services => {
  const session = realSessionDeps();
  return {
  origin: window.location.origin,
  location: () => window.location.href,
  now: Date.now,
  uuid: () => crypto.randomUUID(),
  local: safeLocal,
  tab: safeSession,
  session,
  restartSessions: async () => {
    const ids = restartableSessions(sessionStore.get().sessions);
    await Promise.all(ids.map((id) => restartSession(id, session)));
  },
  join: realJoinDeps(),
  auth: {
    watch: (cb) => onAuthStateChanged(hostAuth(), (user) => cb(user && !user.isAnonymous ? { uid: user.uid, email: user.email } : null)),
    sendLink: (email) => sendSignInLinkToEmail(hostAuth(), email, { url: `${window.location.origin}/host/finish?next=%2Fhost`, handleCodeInApp: true }),
    isSignInLink: (url) => isSignInWithEmailLink(hostAuth(), url),
    signIn: async (email, url) => void (await signInWithEmailLink(hostAuth(), email, url)),
  },
  host: {
    profile: () => callOn(defaultApp(), "hostProfile", {}),
    games: (after) => callOn(defaultApp(), "listGamesByHost", after ? { after } : {}),
    create: (req) => callOn(defaultApp(), "createGame", req),
    reissueRejoinLink: (req) => callOn(defaultApp(), "reissueRejoinLink", req),
    deleteGame: (req) => callOn(defaultApp(), "deleteGame", req),
  },
  lobbyInfo: (gameId) => callOn(defaultApp(), "lobbyInfo", { target: { gameId } }),
  registry: {
    listGames: () => getRegistry().listGames(),
    getSeat: (gameId) => getRegistry().getSeat(gameId),
    getGame: (gameId) => getRegistry().getGame(gameId),
    markSeenResolved: (gameId, resolved) => getRegistry().markSeenResolved(gameId, resolved),
    markSeenDeparture: (gameId, playerId) => getRegistry().markSeenDeparture(gameId, playerId),
    markFinished: (gameId, phase) => getRegistry().markFinished(gameId, phase),
  },
  rememberHost: (gameId, name) => remember(gameId, "host", name),
  copy: (text) => navigator.clipboard.writeText(text),
  share: typeof navigator.share === "function" ? (data) => navigator.share(data) : null,
  };
};
