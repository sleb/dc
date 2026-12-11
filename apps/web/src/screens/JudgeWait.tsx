// Judge waiting (LLD 7 section 7.2): the judge sees the green card and who has played; closing early is the host's alone (#114).
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, JudgeLine, Progress, useLiveView } from "./roundUi";
import { Standings } from "./standings";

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
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={player} />
      <JudgeLine view={player} />
      <p>{t("round.judgeWait", { text: round.green.text })}</p>
      <GreenCard view={player} />
      <Progress view={player} />
    </Screen>
  );
}
