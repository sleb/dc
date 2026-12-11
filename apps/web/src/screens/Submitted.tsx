// Submitted (LLD 7 section 7.2): the viewer's own play and the wait. No other player's card, no notification prompt (M6).
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";
import { Standings } from "./standings";

export function Submitted() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="submitted"><Loading /></Screen>;
  if (!round) return <Screen id="submitted"><Loading rows={3} /></Screen>;
  const submitted = new Set(round.submittedBy);
  const waiting = round.expected.filter((id) => !submitted.has(id)).length;
  const own = player.you.yourSubmission;

  return (
    <Screen id="submitted" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={player} />
      <JudgeLine view={player} />
      <GreenCard view={player} />
      {own && <p>{t("round.submitted", { text: own.text })}</p>}
      <p>{t("round.waitingMore", { n: waiting })}</p>
      <Progress view={player} />
    </Screen>
  );
}
