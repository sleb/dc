// Judging, non-judge (LLD 7 sections 7.2, 7.4): the same reveal order, read-only. "Yours" comes only from the viewer's
// own submission id; a non-submitter has none.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, Progress, playerName, useLiveView } from "./roundUi";
import { Standings } from "./standings";

export function JudgingWait() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgingWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgingWait"><Loading rows={3} /></Screen>;
  const reveal = round.reveal ?? [];
  const own = player.you.yourSubmission?.cardId;
  const judgeName = playerName(player, round.judgeId);
  return (
    <Screen id="judgingWait" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.judging", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="underline">{t("screen.me")}</Link>
      </header>
      <Standings view={player} />
      <GreenCard view={player} />
      <p>{judgeName === null ? t("round.waitingJudgeUnknown") : t("round.waitingJudge", { name: judgeName })}</p>
      <div role="group" className="flex flex-col gap-3" aria-label={t("round.cardsIn", { n: reveal.length })}>
        {reveal.map((card) => (
          <div key={card.submissionId} className="flex flex-col gap-1">
            <Card kind="red" text={card.text} submissionId={card.submissionId} you={own === card.submissionId} />
            {player.settings.variants.pitch && card.pitch !== null && <p className="text-sm text-muted">{card.pitch}</p>}
          </div>
        ))}
      </div>
      <Progress view={player} />
    </Screen>
  );
}
