import { GameIdSchema } from "@dc/contracts";
import type { ReactNode } from "react";
import { Route, Switch } from "wouter";
import { Game, History, Home, HostConsole, HostFinish, HostHome, Me } from "../screens/screens";
import { NotFound } from "./NotFound";

/** The single route table (LLD 7 section 2.2); 5.4 swaps screen bodies without changing routing. */
export const ROUTES = {
  home: "/",
  host: "/host",
  hostFinish: "/host/finish",
  game: (id: string) => `/g/${id}`,
  history: (id: string) => `/g/${id}/history`,
  hostConsole: (id: string) => `/g/${id}/host`,
  me: (id: string) => `/g/${id}/me`,
};

/** `/host/finish?next=`: only a same-origin path (starts with `/`, not `//` or `/\`). */
export const isSafeNext = (next: string | null | undefined): boolean => {
  if (!next || !/^\/(?![/\\])/.test(next)) return false;
  // URL parsing drops tabs and newlines, so "/\t/host" resolves off-origin: check what it resolves to.
  const base = "https://same.invalid";
  return new URL(next, base).origin === base;
};

const WithGame = ({ gameId, children }: { gameId: string | undefined; children: (id: string) => ReactNode }) =>
  gameId && GameIdSchema.safeParse(gameId).success ? <>{children(gameId)}</> : <NotFound />;

export function AppRoutes() {
  return (
    <Switch>
      <Route path={ROUTES.home}><Home /></Route>
      <Route path={ROUTES.host}><HostHome /></Route>
      <Route path={ROUTES.hostFinish}><HostFinish /></Route>
      <Route path="/g/:gameId">{(p) => <WithGame gameId={p.gameId}>{(id) => <Game gameId={id} />}</WithGame>}</Route>
      <Route path="/g/:gameId/history">{(p) => <WithGame gameId={p.gameId}>{() => <History />}</WithGame>}</Route>
      <Route path="/g/:gameId/host">{(p) => <WithGame gameId={p.gameId}>{(id) => <HostConsole gameId={id} />}</WithGame>}</Route>
      <Route path="/g/:gameId/me">{(p) => <WithGame gameId={p.gameId}>{() => <Me />}</WithGame>}</Route>
      <Route><NotFound /></Route>
    </Switch>
  );
}
