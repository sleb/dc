// Judge waiting (LLD 7 section 7.2): the judge line and the green card; who has played is on the seats; closing early is the host's alone (#114).
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Loading, Screen } from "../ui/kit";
import { SceneHeading } from "../ui/SceneHeading";
import { GreenCard, JudgeLine, useLiveView } from "./roundUi";

export function JudgeWait() {
  const view = useLiveView();
  const player = view?.audience === "player" ? view : null;
  const round = player?.round ?? null;
  if (!player) return <Screen id="judgeWait"><Loading /></Screen>;
  if (!round) return <Screen id="judgeWait"><Loading rows={3} /></Screen>;
  return (
    <Screen id="judgeWait" round={round.number}>
      <SceneHeading screen="judgeWait" title={t("round.heading", { n: round.number })} subtitle={h("scene.youJudging")} />
      <JudgeLine view={player} />
      <GreenCard view={player} />
    </Screen>
  );
}
