// Sitting out (LLD 7 section 7.2): the green card, progress and the next-round promise.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";
import { Standings } from "./standings";

export function SitOut() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="sitOut"><Loading /></Screen>;
  if (!round) return <Screen id="sitOut"><Loading rows={3} /></Screen>;
  return (
    <Screen id="sitOut" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={player} />
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <p>{t("round.sitOut")}</p>
      <Progress view={player} />
    </Screen>
  );
}
