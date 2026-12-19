// Sitting out (LLD 7 section 7.2): the green card, the judge line and the next-round promise.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, useLiveView } from "./roundUi";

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
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <p>{h("round.sitOut")}</p>
    </Screen>
  );
}
