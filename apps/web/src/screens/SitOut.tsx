// Sitting out (LLD 7 section 7.2): the green card, the judge line and the next-round promise.
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Loading, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { GreenCard, JudgeLine, judgeSubtitle, useLiveView } from "./roundUi";

export function SitOut() {
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="sitOut"><Loading /></Screen>;
  if (!round) return <Screen id="sitOut"><Loading rows={3} /></Screen>;
  return (
    <Screen id="sitOut" round={round.number}>
      <SceneHeading screen="sitOut" title={t("round.heading", { n: round.number })} subtitle={judgeSubtitle(player)} />
      <JudgeLine view={player} />
      <GreenCard view={player} />
      <p>{h("round.sitOut")}</p>
    </Screen>
  );
}
