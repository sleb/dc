// Judging, non-judge (LLD 7 sections 7.2, 7.4): the same reveal order, read-only. "Yours" comes only from the viewer's
// own submission id; a non-submitter has none.
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { h } from "../i18n/lazyCopy";
import { Loading, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { GreenCard, playerName, useLiveView } from "./roundUi";

export function JudgingWait() {
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgingWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgingWait"><Loading rows={3} /></Screen>;
  const reveal = round.reveal ?? [];
  const judge = playerName(player, round.judgeId);
  const own = player.you.yourSubmission?.cardId;
  return (
    <Screen id="judgingWait" round={round.number}>
      <SceneHeading screen="judgingWait" title={t("round.heading", { n: round.number })} subtitle={judge === null ? null : h("scene.picking", { name: judge })} />
      <GreenCard view={player} />
      <div role="group" className="flex flex-col gap-3" aria-label={h("round.cardsIn", { n: reveal.length })}>
        {reveal.map((card) => {
          const pitch = player.settings.variants.pitch ? card.pitch : null;
          return (
            <div key={card.submissionId} className="flex flex-wrap items-center gap-2">
              <Card kind="red" compact text={card.text} describedBy={pitch === null ? undefined : card.submissionId} submissionId={card.submissionId} you={own === card.submissionId} className={pitch === null ? undefined : "!w-36 shrink-0"} />
              {pitch !== null && <q id={card.submissionId} data-pitch className="w-36 grow text-sm text-muted [overflow-wrap:anywhere]"><em>{pitch}</em></q>}
            </div>
          );
        })}
      </div>
    </Screen>
  );
}
