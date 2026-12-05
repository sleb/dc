// The `/g/:id*` routes' screens by session status, then by view (LLD 7 sections 3.2 and 7.1).
import { useContext, useEffect } from "react";
import { Link, Redirect } from "wouter";
import { useServices } from "../app/services";
import { GameContext, useGame } from "../game/GameSession";
import { screenFor } from "../game/screenFor";
import { t } from "../i18n/t";
import { startSession, useSession } from "../session/sessionStore";
import { ConnectionChip } from "../ui/ConnectionChip";
import { Loading, Screen, Title } from "../ui/kit";
import { GameSheets } from "../ui/Sheets";
import { Board } from "./Board";
import { Hand } from "./Hand";
import { Join } from "./Join";
import { JudgeReveal } from "./JudgeReveal";
import { JudgeWait } from "./JudgeWait";
import { JudgingWait } from "./JudgingWait";
import { Lobby } from "./Lobby";
import { MeLive } from "./Me";
import { NeedsLink } from "./NeedsLink";
import { Over } from "./Over";
import { Paused } from "./Paused";
import { Ready } from "./Ready";
import { ResultPanel } from "./ResultPanel";
import { SitOut } from "./SitOut";
import { Submitted } from "./Submitted";
import { SwitchSeat } from "./SwitchSeat";
import { Write } from "./Write";

const placeholder = (id: string, text: string) => (
  <Screen id={id}>
    <Title>{text}</Title>
  </Screen>
);

function useOpenSession(gameId: string) {
  const services = useServices();
  useEffect(() => void startSession(gameId, services.session), [services, gameId]);
  return useSession(gameId);
}

function GameStatus() {
  const conn = useGame((s) => s.conn);
  const updateNeeded = useGame((s) => s.updateNeeded);
  return (
    <div className="mx-auto max-w-xl px-4">
      <ConnectionChip conn={conn} />
      {updateNeeded && <p role="alert">{t("update.needed")}</p>}
    </div>
  );
}

const PANEL_KEYS = new Set(["hand", "submitted", "judgeWait", "judgeReveal", "judgingWait", "sitOut", "paused", "board"]);

/** An open game by its latest view (LLD 7 section 7.1). 5.6 built the round screens and the Board. */
export function GameBody({ gameId, slowAfterMs }: { gameId: string; slowAfterMs?: number }) {
  const view = useGame((s) => s.view);
  const unavailable = useGame((s) => s.spectatorUnavailable);
  const key = view ? screenFor(view) : null;
  const loading = (
    <Screen id="game">
      <Loading {...(slowAfterMs !== undefined && { slowAfterMs })} />
    </Screen>
  );
  const body = key === null ? (
    unavailable ? <Board /> : loading
  ) : key === "lobby" ? (
    <Lobby />
  ) : key === "write" ? (
    <Write />
  ) : key === "ready" ? (
    <Ready />
  ) : key === "hand" ? (
    <Hand />
  ) : key === "submitted" ? (
    <Submitted />
  ) : key === "judgeWait" ? (
    <JudgeWait />
  ) : key === "judgeReveal" ? (
    <JudgeReveal />
  ) : key === "judgingWait" ? (
    <JudgingWait />
  ) : key === "sitOut" ? (
    <SitOut />
  ) : key === "paused" ? (
    <Paused />
  ) : key === "board" ? (
    <Board />
  ) : key === "over" ? (
    <Over />
  ) : key === "unknown" ? (
    <Screen id="unknown">
      <p role="alert">{t("update.needed")}</p>
    </Screen>
  ) : (
    <Screen id={key}>
      <Title>{t("game.started")}</Title>
      <p>{t("game.notBuilt")}</p>
      {view?.audience === "player" && <Link href={`/g/${gameId}/me`} className="underline">{t("screen.me")}</Link>}
    </Screen>
  );
  return (
    <>
      <GameStatus />
      {key !== null && PANEL_KEYS.has(key) && (
        <div className="mx-auto w-full max-w-xl px-4">
          <ResultPanel />
        </div>
      )}
      {body}
    </>
  );
}

export function Game({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  const game = useContext(GameContext);
  const body = () => {
    if (!s || s.status === "resolving" || s.status === "redeeming")
      return (
        <Screen id="loading">
          <Loading />
        </Screen>
      );
    if (s.status === "confirmSwitch") return <SwitchSeat gameId={gameId} name={s.name} />;
    if (s.status === "needsLink") return <NeedsLink gameId={gameId} reason={s.reason} {...(s.retryAfterSec !== undefined && { retryAfterSec: s.retryAfterSec })} />;
    if (s.status === "invite") return <Join gameId={gameId} />;
    // Placeholders: the Gone and Departed screens are 5.7's.
    if (s.status === "gone") return placeholder("gone", t("gone.title"));
    if (s.status === "departed") return placeholder("departed", t(s.reason === "left" ? "departed.left" : s.reason === "removed" ? "departed.removed" : "departed.gone"));
    return game ? (
      <GameBody gameId={gameId} />
    ) : (
      <Screen id="game">
        <Loading />
      </Screen>
    );
  };
  return (
    <>
      {body()}
      <GameSheets gameId={gameId} />
    </>
  );
}

export function Me({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  const game = useContext(GameContext);
  if (!s || s.status === "resolving" || s.status === "redeeming" || (s.status === "live" && !game))
    return (
      <Screen id="me">
        <Loading />
      </Screen>
    );
  return s.status === "live" ? <MeLive gameId={gameId} /> : <Redirect to={`/g/${gameId}`} replace />;
}

export function HostConsole({ gameId }: { gameId: string }) {
  const s = useOpenSession(gameId);
  if (!s || s.status === "resolving" || s.status === "redeeming") return placeholder("loading", t("loading"));
  if (s.status === "confirmSwitch") return <SwitchSeat gameId={gameId} name={s.name} />;
  if (s.status === "live" && s.kind === "host") return placeholder("host-console", t("screen.hostConsole"));
  return <Redirect to={`/g/${gameId}`} replace />;
}

export const History = () => placeholder("history", t("screen.history"));
