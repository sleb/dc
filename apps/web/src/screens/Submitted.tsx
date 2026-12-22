// Submitted (LLD 7 section 7.2): the viewer's own play and the wait. No other player's card, no notification prompt (M7).
import { t } from "../i18n/t";
import { Loading, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { GreenCard, JudgeLine, judgeSubtitle, useLiveView } from "./roundUi";

export function Submitted() {
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="submitted"><Loading /></Screen>;
  if (!round) return <Screen id="submitted"><Loading rows={3} /></Screen>;
  const own = player.you.yourSubmission;

  return (
    <Screen id="submitted" round={round.number}>
      <SceneHeading screen="submitted" title={t("round.heading", { n: round.number })} subtitle={judgeSubtitle(player)} />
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
