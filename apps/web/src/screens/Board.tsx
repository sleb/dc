// The read-only Board (LLD 7 sections 7.1, 7.2): a spectator or an unseated host after the lobby. No hand, no reveal,
// no vote and no host controls; the result panel is the same one seated players get.
import { Link } from "wouter";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { Note, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, PauseReason, Progress, useLiveView, playerName } from "./roundUi";
import { Standings } from "./standings";
import { packLine } from "./gameLabels";

export function Board() {
  const view = useLiveView();
  const unavailable = useGame((s) => s.spectatorUnavailable);
  if (!view && !unavailable) return null;
  const winner = view === null ? null : playerName(view, view.winnerId);
  return (
    <Screen id="board">
      <Title>{t("round.spectating")}</Title>
      {unavailable && <p role="status">{t("round.spectatorOff")}</p>}
      {view && (
        <>
          <Standings view={view} list="open" />
          {view.phase === "LOBBY" && <p>{packLine(view.settings.pack)}</p>}
          {view.paused && <p>{t("round.paused")}</p>}
          <PauseReason view={view} writer={false} />
          {view.round && (
            <>
              <JudgeLine view={view} />
              <GreenCard view={view} />
              <Progress view={view} />
            </>
          )}
          {winner !== null && <p>{t("over.winner", { name: winner })}</p>}
        </>
      )}
      <Note><Link href="/" className="underline">{t("home.back")}</Link></Note>
    </Screen>
  );
}
