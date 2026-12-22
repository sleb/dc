// The ready screen (LLD 7 section 7.2): counts only, who is still writing (players[].cardsLeft and progress, #132), and the WRITING/PLAYING copy difference. Draft text is
// never shown back to the player who finished writing (LLD 2 section 5.3).
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { Note, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { PauseReason, WritingList, stillWriting, type LivePlayer } from "./roundUi";

export function Ready() {
  const view = useGame((s) => s.view);
  if (view === null || view.kind !== "live" || view.audience !== "player") return null;
  const live = view as LivePlayer;
  // #132: the seats still writing (cardsLeft, with progress when present); in PLAYING, waitingOn also holds submitters and the judge, who are not listed.
  const waiting = stillWriting(live);

  return (
    <Screen id="ready">
      <SceneHeading screen="ready" title={t("ready.title")} />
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
