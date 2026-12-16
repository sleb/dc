// The live standings strip (#142, #171, #192; LLD 7 sections 7.2, 7.3 and 9.2): one compact strip in the table header on
// every live scene, the Board, Over and Me. The seat plates are the live score display and the over ResultScene owns the
// ranked final standings. It reads only what LLD 2 section 4.2 already publishes (players[] score, target, round.number and
// the viewer's own id), so it is never a compute and never a second live region.
import { t } from "../i18n/t";
import type { LiveView } from "./roundUi";

/** The compact strip: the viewer's points and the target, or the target alone without a seat; the round when there is one. */
export function Standings({ view }: { view: LiveView }) {
  const mine = view.audience === "player" ? view.players.find((p) => p.id === view.you.playerId) : undefined;
  const line = view.audience === "player"
    ? t("standings.you", { score: mine?.score ?? 0, target: view.target })
    : t("standings.spectator", { target: view.target });
  const round = view.round === null ? null : view.round.number;
  return (
    <section data-standings className="flex flex-col gap-1">
      <p data-standings-strip className="text-sm">{line}{round !== null && ` ${t("standings.round", { n: round })}`}</p>
    </section>
  );
}
