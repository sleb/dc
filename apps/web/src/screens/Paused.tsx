// Paused (LLD 7 section 7.2): why (the view's `pause`, #129), what happens next, who is still writing; invite someone from the
// banner's Share invite with the existing share sheet when the count line applies, and keep Me (leave) reachable.
// No End game button here: the host gets a link to the console.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { openSheet } from "../lib/uiStore";
import { Button, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, PauseReason, useLiveView } from "./roundUi";

export function Paused() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  if (!player) return null;
  const round = player.round;

  return (
    <Screen id="paused">
      <header className="flex items-start justify-between gap-2">
        <Title>{round ? t("round.heading", { n: round.number }) : h("round.paused")}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <p>{h("round.paused")}</p>
      <PauseReason view={player} writer={false} action={<Button look="ghost" onClick={() => openSheet({ kind: "share", gameId: game.gameId, roomCode: player.you.roomCode })}>{h("share.share")}</Button>} />
      {player.you.isHost && <Link href={`/g/${game.gameId}/host`} className="inline-flex min-h-11 items-center underline">{h("pause.hostConsole")}</Link>}
      <JudgeLine view={player} />
      <GreenCard view={player} />
    </Screen>
  );
}
