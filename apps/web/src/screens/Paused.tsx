// Paused (LLD 7 section 7.2): why (the view's `pause`, #129), what happens next, who is still writing; invite someone with
// the existing share sheet, and keep Me (leave) reachable. No End game button here: the host gets a link to the console.
import { lazy, Suspense, useState } from "react";
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, PauseReason, useLiveView } from "./roundUi";

const ShareSheet = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.ShareSheet })));

export function Paused() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const [sharing, setSharing] = useState(false);
  if (!player) return null;
  const round = player.round;

  return (
    <Screen id="paused">
      <header className="flex items-start justify-between gap-2">
        <Title>{round ? t("round.heading", { n: round.number }) : t("round.paused")}</Title>
        <div className="flex items-center gap-2">
          <Button look="ghost" onClick={() => setSharing(true)}>{t("lobby.share")}</Button>
          <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
        </div>
      </header>
      <p>{t("round.paused")}</p>
      <PauseReason view={player} writer={false} />
      {player.you.isHost && <Link href={`/g/${game.gameId}/host`} className="inline-flex min-h-11 items-center underline">{t("pause.hostConsole")}</Link>}
      <JudgeLine view={player} />
      <GreenCard view={player} />
      {sharing && <Suspense fallback={null}><ShareSheet gameId={game.gameId} roomCode={player.you.roomCode} onClose={() => setSharing(false)} /></Suspense>}
    </Screen>
  );
}
