// Everything the screens do outside React (LLD 7 section 2.1): `app/live.ts` binds it, tests pass fakes.
import { createContext, useContext, useEffect, useState } from "react";
import type { CallRequest, CallResponse } from "../firebase/callable";
import type { SafeStorage } from "../lib/storage";
import type { JoinDeps } from "../session/join";
import type { Registry } from "../session/registry";
import type { SessionDeps } from "../session/sessionStore";

export type HostUser = { uid: string; email: string | null };
export type Services = {
  /** `location.origin`: share and rejoin links are built on it. */
  origin: string;
  /** The page's current URL, for `/host/finish`. */
  location(): string;
  now(): number;
  uuid(): string;
  local: SafeStorage;
  /** The tab's `sessionStorage`, guarded: the unconfirmed card selection. */
  tab: SafeStorage;
  session: SessionDeps;
  /** Re-resolves every open game session that is not live (after a host sign-in, without a reload). */
  restartSessions(): Promise<void>;
  join: JoinDeps;
  /** The default app's Auth: the host's. */
  auth: {
    /** Called once Auth has restored, then on every change; null when no host is signed in. */
    watch(cb: (user: HostUser | null) => void): () => void;
    sendLink(email: string): Promise<void>;
    isSignInLink(url: string): boolean;
    signIn(email: string, url: string): Promise<void>;
  };
  host: {
    profile(): Promise<CallResponse<"hostProfile">>;
    games(after?: CallRequest<"listGamesByHost">["after"]): Promise<CallResponse<"listGamesByHost">>;
    create(req: CallRequest<"createGame">): Promise<CallResponse<"createGame">>;
    reissueRejoinLink(req: CallRequest<"reissueRejoinLink">): Promise<CallResponse<"reissueRejoinLink">>;
    deleteGame(req: CallRequest<"deleteGame">): Promise<CallResponse<"deleteGame">>;
  };
  lobbyInfo(gameId: string): Promise<CallResponse<"lobbyInfo">>;
  registry: Pick<Registry, "listGames" | "getSeat" | "getGame" | "markSeenResolved" | "markSeenDeparture" | "markFinished">;
  rememberHost(gameId: string, name: string): Promise<void>;
  copy(text: string): Promise<void>;
  /** `navigator.share`, where there is one. */
  share: ((data: { url: string }) => Promise<void>) | null;
};

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error("no services here");
  return services;
}

/** `undefined` until Auth has restored. */
export function useHostUser(): HostUser | null | undefined {
  const { auth } = useServices();
  const [user, setUser] = useState<HostUser | null | undefined>(undefined);
  useEffect(() => auth.watch(setUser), [auth]);
  return user;
}
