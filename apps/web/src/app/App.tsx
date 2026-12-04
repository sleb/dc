import { Router } from "wouter";
import { createGameHolds, GameHoldsContext } from "../game/GameSession";
import { realGameDeps } from "../game/live";
import { useBlocked } from "../session/sessionStore";
import { BlockedScreen } from "./BlockedScreen";
import { ErrorBoundary } from "./ErrorBoundary";
import { AppRoutes } from "./routes";

const gameHolds = createGameHolds(realGameDeps());

/** A hard block replaces everything (LLD 7 section 8.5); otherwise the route table. */
function Shell() {
  const blocked = useBlocked();
  return blocked ? <BlockedScreen reason={blocked} /> : <AppRoutes />;
}

export function App() {
  return (
    <ErrorBoundary>
      <GameHoldsContext value={gameHolds}>
        <Router>
          <Shell />
        </Router>
      </GameHoldsContext>
    </ErrorBoundary>
  );
}
