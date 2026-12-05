// Paused (LLD 7 section 7.2): invite someone with the existing share sheet, and keep Me (leave) reachable. No End game
// here; that is 5.7's host console.
import { useState } from "react";
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Button, Screen, Title } from "../ui/kit";
import { ShareSheet } from "../ui/Sheets";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";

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
          <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
        </div>
      </header>
      <p>{t("round.paused")}</p>
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <Progress view={player} />
      {sharing && <ShareSheet gameId={game.gameId} roomCode={player.you.roomCode} onClose={() => setSharing(false)} />}
    </Screen>
  );
}
