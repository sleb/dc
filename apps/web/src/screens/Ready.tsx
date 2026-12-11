// The ready screen (LLD 7 section 7.2): counts only, who is still writing (players[].cardsLeft and progress, #132), and the WRITING/PLAYING copy difference. Draft text is
// never shown back to the player who finished writing (LLD 2 section 5.3).
import { Link } from "wouter";
import { useGame, useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Note, Screen, Title } from "../ui/kit";
import { PauseReason, WritingList, stillWriting, type LivePlayer } from "./roundUi";
import { Standings } from "./standings";

export function Ready() {
  const game = useGameSession();
  const view = useGame((s) => s.view);
  if (view === null || view.kind !== "live" || view.audience !== "player") return null;
  const live = view as LivePlayer;
  // #132: the seats still writing (cardsLeft, with progress when present); in PLAYING, waitingOn also holds submitters and the judge, who are not listed.
  const waiting = stillWriting(live);

  return (
    <Screen id="ready">
      <header className="flex items-start justify-between gap-2">
        <Title>{t("ready.title")}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={live} />
      <p>{t(live.phase === "WRITING" ? "ready.waiting" : "ready.playing")}</p>
      <PauseReason view={live} writer={false} />
      {waiting.length === 0 ? (
        <Note>{t("ready.everyone")}</Note>
      ) : (
        <>
          <h2 className="text-lg font-medium">{t("ready.stillToWrite")}</h2>
          <WritingList label={t("ready.stillToWrite")} writers={waiting} />
        </>
      )}
    </Screen>
  );
}
