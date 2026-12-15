// Judge waiting (LLD 7 section 7.2): the judge line and the green card; who has played is on the seats; closing early is the host's alone (#114).
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, useLiveView } from "./roundUi";

export function JudgeWait() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgeWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgeWait"><Loading rows={3} /></Screen>;
  return (
    <Screen id="judgeWait" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.heading", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <JudgeLine view={player} />
      <GreenCard view={player} />
    </Screen>
  );
}
