import { GameIdSchema } from "@dc/contracts";
import { lazy, Suspense, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Route, Switch } from "wouter";
import { GameContext, GameHoldsContext } from "../game/GameSession";
import { Game } from "../screens/Game";
import { Loading } from "../ui/kit";
import { NotFound } from "./NotFound";

export { isSafeNext } from "./safeNext";

/** The single route table (LLD 7 section 2.2). */
export const ROUTES = {
  home: "/",
  host: "/host",
  hostFinish: "/host/finish",
  games: "/games",
  game: (id: string) => `/g/${id}`,
  history: (id: string) => `/g/${id}/history`,
  hostConsole: (id: string) => `/g/${id}/host`,
  me: (id: string) => `/g/${id}/me`,
};

// The host's screens, Past games, History and Me are their own chunks: players never load the host ones (LLD 7 section 10.1).
const Home = lazy(() => import("../screens/Home").then((m) => ({ default: m.Home })));
const HostHome = lazy(() => import("../screens/HostHome").then((m) => ({ default: m.HostHome })));
const HostFinish = lazy(() => import("../screens/HostFinish").then((m) => ({ default: m.HostFinish })));
const HostConsole = lazy(() => import("../screens/HostConsole").then((m) => ({ default: m.HostConsole })));
const PastGames = lazy(() => import("../screens/PastGames").then((m) => ({ default: m.PastGames })));
const History = lazy(() => import("../screens/History").then((m) => ({ default: m.History })));
const Me = lazy(() => import("../screens/Me").then((m) => ({ default: m.Me })));
const Lazy = ({ children }: { children: ReactNode }) => <Suspense fallback={<Loading />}>{children}</Suspense>;

const noHolds = () => () => {};
/** Every `/g/:id` route holds its game while mounted (LLD 7 section 3.1) and provides it to the screens. */
function HeldGame({ gameId, children }: { gameId: string; children: ReactNode }) {
  const holds = useContext(GameHoldsContext);
  useEffect(() => holds?.hold(gameId), [holds, gameId]);
  const game = useSyncExternalStore(holds?.subscribe ?? noHolds, () => holds?.get(gameId) ?? null);
  return <GameContext value={game}>{children}</GameContext>;
}

const WithGame = ({ gameId, children }: { gameId: string | undefined; children: (id: string) => ReactNode }) =>
  gameId && GameIdSchema.safeParse(gameId).success ? <HeldGame gameId={gameId}>{children(gameId)}</HeldGame> : <NotFound />;

export function AppRoutes() {
  return (
    <Switch>
      <Route path={ROUTES.home}><Lazy><Home /></Lazy></Route>
      <Route path={ROUTES.host}><Lazy><HostHome /></Lazy></Route>
      <Route path={ROUTES.hostFinish}><Lazy><HostFinish /></Lazy></Route>
      <Route path={ROUTES.games}><Lazy><PastGames /></Lazy></Route>
      <Route path="/g/:gameId">{(p) => <WithGame gameId={p.gameId}>{(id) => <Game gameId={id} />}</WithGame>}</Route>
      <Route path="/g/:gameId/history">{(p) => <WithGame gameId={p.gameId}>{(id) => <Lazy><History gameId={id} /></Lazy>}</WithGame>}</Route>
      <Route path="/g/:gameId/host">{(p) => <WithGame gameId={p.gameId}>{(id) => <Lazy><HostConsole gameId={id} /></Lazy>}</WithGame>}</Route>
      <Route path="/g/:gameId/me">{(p) => <WithGame gameId={p.gameId}>{(id) => <Lazy><Me gameId={id} /></Lazy>}</WithGame>}</Route>
      <Route><NotFound /></Route>
    </Switch>
  );
}
