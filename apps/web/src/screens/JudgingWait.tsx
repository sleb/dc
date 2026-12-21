// Judging, non-judge (LLD 7 sections 7.2, 7.4): the same reveal order, read-only. "Yours" comes only from the viewer's
// own submission id; a non-submitter has none.
import { Link } from "wouter";
import { useGameSession } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Loading, Screen, Title } from "../ui/kit";
import { GreenCard, useLiveView } from "./roundUi";

export function JudgingWait() {
  const game = useGameSession();
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgingWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgingWait"><Loading rows={3} /></Screen>;
  const reveal = round.reveal ?? [];
  const own = player.you.yourSubmission?.cardId;
  return (
    <Screen id="judgingWait" round={round.number}>
      <header className="flex items-start justify-between gap-2">
        <Title>{t("round.judging", { n: round.number })}</Title>
        <Link href={`/g/${game.gameId}/me`} className="inline-flex min-h-11 items-center underline">{t("screen.me")}</Link>
      </header>
      <GreenCard view={player} />
      <div role="group" className="flex flex-col gap-3" aria-label={t("round.cardsIn", { n: reveal.length })}>
        {reveal.map((card) => {
          const pitch = player.settings.variants.pitch ? card.pitch : null;
          return (
            <div key={card.submissionId} className="flex flex-wrap items-center gap-2">
              <Card kind="red" compact text={card.text} describedBy={pitch === null ? undefined : card.submissionId} submissionId={card.submissionId} you={own === card.submissionId} className="!w-36 shrink-0" />
              {pitch !== null && <q id={card.submissionId} data-pitch className="w-36 grow text-sm text-muted [overflow-wrap:anywhere]"><em>{pitch}</em></q>}
            </div>
          );
        })}
      </div>
    </Screen>
  );
}
