// The live standings block (#142, #171, #192, #207; LLD 7 sections 7.1a, 7.2, 7.3 and 9.2): one compact band in the table
// header on every non-lobby live scene, the Board, Over and Me (#233: no band in phase LOBBY). The screen-reader line stays the exact one-line sr-only
// `[data-standings-strip]`, while the tinted visible band is an aria-hidden three-slot HUD (`Round {n}` only when a round
// exists, `First to {target}`, and `You {score} of {target}` or `Watching`). The seat plates are the live score display and
// the over ResultScene owns the ranked final standings. It reads only what LLD 2 section 4.2 already publishes (players[]
// score, target, round.number and the viewer's own id), so it is never a compute and never a second live region.
import { t } from "../i18n/t";
import type { LiveView } from "./roundUi";

/** The compact band: the viewer's points and the target, or the target alone without a seat; the round when there is one. `className` lets Game grow it in the header row while Me keeps a plain block. */
export function Standings({ view, className }: { view: LiveView; className?: string }) {
  const player = view.audience === "player";
  const mine = player ? view.players.find((p) => p.id === view.you.playerId) : undefined;
  const score = mine?.score ?? 0;
  const line = player ? t("standings.you", { score, target: view.target }) : t("standings.spectator", { target: view.target });
  const round = view.round === null ? null : view.round.number;
  return (
    <section data-standings className={`hud bg-tile text-muted ${className ?? ""}`}>
      <p data-standings-strip className="sr-only">{line}{round !== null && ` ${t("standings.round", { n: round })}`}</p>
      <div data-standings-hud aria-hidden="true" className="flex items-center justify-between gap-1">
        <span data-standings-slot="round">{round !== null && <>{`${t("standings.hudRound")} `}<b>{round}</b></>}</span>
        <span data-standings-slot="target">{`${t("standings.hudTarget")} `}<b>{view.target}</b></span>
        <span data-standings-slot="you">{player ? <>{`${t("standings.hudYou")} `}<b>{score}</b>{` ${t("standings.hudOf", { target: view.target })}`}</> : t("standings.hudWatching")}</span>
      </div>
    </section>
  );
}
