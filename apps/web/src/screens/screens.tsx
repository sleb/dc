import { Redirect } from "wouter";
import { useContext, useEffect, type ReactNode } from "react";
import { GameContext, useGame } from "../game/GameSession";
import { ConnectionChip } from "../ui/ConnectionChip";
import { t } from "../i18n/t";
import { ROUTES } from "../app/routes";
import { realSessionDeps } from "../session/live";
import { startSession, useSession } from "../session/sessionStore";
import { SwitchSeat } from "./SwitchSeat";

// Placeholders: 5.4 swaps the bodies (the `data-screen` attribute is what its tests find) without touching routing.
const Screen = ({ id, children }: { id: string; children: ReactNode }) => (
  <main data-screen={id} className="p-4">
    {children}
  </main>
);
const title = (id: string, text: string) => (
  <Screen id={id}>
    <h1 className="text-2xl font-semibold">{text}</h1>
  </Screen>
);

export const Home = () => (
  <Screen id="home">
    <h1 className="text-2xl font-semibold">{t("app.name")}</h1>
  </Screen>
);
export const HostHome = () => title("host-home", t("screen.host"));
export const HostFinish = () => title("host-finish", t("screen.hostFinish"));
export const History = () => title("history", t("screen.history"));
export const Me = () => title("me", t("screen.me"));

function useOpenSession(gameId: string) {
  useEffect(() => void startSession(gameId, realSessionDeps()), [gameId]);
  return useSession(gameId);
}

/** The real NeedsLink screen is 5.4's; this one already carries the recovery copy and the reason. */
export function NeedsLink({ reason, retryAfterSec }: { reason: "missing" | "notFound" | "rateLimited" | "revoked" | "failed"; retryAfterSec?: number }) {
  const detail = reason === "notFound" ? t("needsLink.notFound") : reason === "revoked" ? t("needsLink.revoked") : reason === "failed" ? t("needsLink.failed") : reason === "rateLimited" ? t("needsLink.rateLimited", { sec: retryAfterSec ?? 0 }) : null;
  return (
    <Screen id="needs-link">
      <h1 className="text-2xl font-semibold">{t("needsLink.title")}</h1>
      {detail && <p>{detail}</p>}
      <p>{t("needsLink.body")}</p>
    </Screen>
  );
}

function GameStatus() {
  const conn = useGame((s) => s.conn);
  const updateNeeded = useGame((s) => s.updateNeeded);
  return (
    <>
      <ConnectionChip conn={conn} />
      {updateNeeded && <p role="alert">{t("update.needed")}</p>}
    </>
  );
}
function LiveGame({ kind }: { kind: string }) {
  const game = useContext(GameContext);
  return (
    <Screen id="game">
      {game && <GameStatus />}
      <h1 className="text-2xl font-semibold">{t("screen.live", { kind })}</h1>
    </Screen>
  );
}

export function Game({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  if (!s || s.status === "resolving" || s.status === "redeeming") return title("loading", t("loading"));
  if (s.status === "confirmSwitch") return <SwitchSeat gameId={gameId} name={s.name} />;
  if (s.status === "needsLink") return <NeedsLink reason={s.reason} {...(s.retryAfterSec === undefined ? {} : { retryAfterSec: s.retryAfterSec })} />;
  if (s.status === "invite") return title("invite", t("screen.invite"));
  // Placeholders: the Gone and Departed screens are 5.7's.
  if (s.status === "gone") return title("gone", t("gone.title"));
  if (s.status === "departed") return title("departed", t(s.reason === "left" ? "departed.left" : s.reason === "removed" ? "departed.removed" : "departed.gone"));
  return <LiveGame kind={s.kind} />;
}

export function HostConsole({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  if (!s || s.status === "resolving" || s.status === "redeeming") return title("loading", t("loading"));
  if (s.status === "confirmSwitch") return <SwitchSeat gameId={gameId} name={s.name} />;
  if (s.status === "live" && s.kind === "host") return title("host-console", t("screen.hostConsole"));
  return <Redirect to={ROUTES.game(gameId)} replace />;
}
