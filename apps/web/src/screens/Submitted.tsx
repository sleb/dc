// Submitted (LLD 7 section 7.2): the viewer's own play and the wait. No other player's card, no notification prompt (M7).
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, useLiveView } from "./roundUi";

export function Submitted() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="submitted"><Loading /></Screen>;
  if (!round) return <Screen id="submitted"><Loading rows={3} /></Screen>;
  const own = player.you.yourSubmission;

  return (
    <Screen id="submitted" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <GreenCard view={player} />
      {own && (
        <p data-submitted-note className="rounded-lg border border-muted bg-tile p-3">
          {t(own.pitch ? "round.submittedPitch" : "round.submittedPlain", { text: own.text })}
        </p>
      )}
    </Screen>
  );
}
