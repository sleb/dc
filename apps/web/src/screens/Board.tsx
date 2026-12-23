// The read-only Board (LLD 7 sections 7.1, 7.2): a spectator or an unseated host after the lobby. No hand, no reveal,
// no vote and no host controls; in LOBBY it shows the shared static settings chips, and later phases show neither chips
// nor a pack line. The result panel is the same one seated players get. The over base's ResultScene carries
// the winner line and final standings, so the Board has no duplicate Winner line (#192).
import { Link } from "wouter";
import { useGame } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Note, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { GreenCard, JudgeLine, judgeSubtitle, PauseReason, useLiveView } from "./roundUi";
import { SettingsChips } from "./SettingsChips";

export function Board() {
  const view = useLiveView();
  const unavailable = useGame((s) => s.spectatorUnavailable);
  if (!view && !unavailable) return null;
  return (
    <Screen id="board">
      <SceneHeading screen="board" title={h("round.spectating")} subtitle={view === null ? null : view.paused ? h("round.paused") : judgeSubtitle(view)} />
      {unavailable && <p role="status">{h("round.spectatorOff")}</p>}
      {view && (
        <>
          {view.phase === "LOBBY" && (
            <>
              <SettingsChips view={view} />
              <Note>{t("lobby.waiting")}</Note>
            </>
          )}
          <PauseReason view={view} writer={false} />
          {view.round && (
            <>
              <JudgeLine view={view} />
              <GreenCard view={view} />
            </>
          )}
        </>
      )}
      <Note><Link href="/" className="inline-flex min-h-11 items-center underline">{t("home.back")}</Link></Note>
    </Screen>
  );
}
