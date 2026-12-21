import { lazy, Suspense, useState } from "react";
import { Router } from "wouter";
import { createGameHolds, GameHoldsContext } from "../game/GameSession";
import { realGameDeps } from "../game/live";
import { useBlocked } from "../session/sessionStore";
import { BlockedScreen } from "./BlockedScreen";
import { ErrorBoundary } from "./ErrorBoundary";
import { realServices } from "./live";
import { AppRoutes } from "./routes";
import { ServicesContext, type Services } from "./services";

const gameHolds = createGameHolds(realGameDeps());
// The non-blocking update/offline banner is rare and late-shown; it rides the existing lazy Sheets chunk (#229 entry budget).
const UpdateBanner = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.UpdateBanner })));

/** A hard block replaces everything (LLD 7 section 8.5); otherwise the route table, under the one banner. */
function Shell() {
  const blocked = useBlocked();
  return (
    <>
      <Suspense fallback={null}><UpdateBanner /></Suspense>
      {blocked ? <BlockedScreen reason={blocked} /> : <AppRoutes />}
    </>
  );
}

/** Tests pass fake `services`. */
export function App({ services }: { services?: Services }) {
  const [bound] = useState(() => services ?? realServices());
  return (
    <ErrorBoundary>
      <ServicesContext value={bound}>
        <GameHoldsContext value={gameHolds}>
          <Router>
            <Shell />
          </Router>
        </GameHoldsContext>
      </ServicesContext>
    </ErrorBoundary>
  );
}
