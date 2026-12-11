// The live standings (#142, LLD 7 sections 7.2, 7.3 and 9.2): one compact strip and one native disclosure, from the
// live view alone. It reads only what LLD 2 section 4.2 already publishes (players[] name/score/joinOrder, target,
// resolved, round.number and the viewer's own id), so it is never a compute and never a second live region.
import { t } from "../i18n/t";
import type { LiveView } from "./roundUi";

type List = "closed" | "open" | "none";

const sorted = (view: LiveView) => [...view.players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);

/** The highest score, or 0: nobody is a leader before anyone has scored. */
const topScore = (view: LiveView) => view.players.reduce((max, p) => Math.max(max, p.score), 0);

/** The compact strip: the viewer's points and the target, or the target alone without a seat; the round when there is one. */
function Strip({ view }: { view: LiveView }) {
  const mine = view.audience === "player" ? view.players.find((p) => p.id === view.you.playerId) : undefined;
  const line = view.audience === "player"
    ? t("standings.you", { score: mine?.score ?? 0, target: view.target })
    : t("standings.spectator", { target: view.target });
  const round = view.round === null ? null : view.round.number;
  return <p data-standings-strip className="text-sm">{line}{round !== null && ` ${t("standings.round", { n: round })}`}</p>;
}

/** One row per seat in score order, then join order; every top score is marked in words as well as by attribute. */
function ScoreRows({ view, top }: { view: LiveView; top: number }) {
  return (
    <ol aria-label={t("round.scores")} data-scores className="flex flex-col gap-1">
      {sorted(view).map((p) => (
        <li key={p.id} className="flex min-h-11 items-center justify-between gap-3">
          <span data-name className="break-all">{p.name}</span>
          <span className="flex items-center gap-2">
            {top > 0 && p.score === top && <span data-leader className="text-sm text-muted">{t("standings.leader")}</span>}
            <span data-points className="font-semibold">{p.score}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The shared block. `closed` (the player screens) puts the rows behind a native `<summary>`; `open` (the Board and
 * Over) shows them in flow with no summary; `none` (Me) shows the strip alone.
 */
export function Standings({ view, list = "closed" }: { view: LiveView; list?: List }) {
  const top = topScore(view);
  const played = view.resolved === 1 ? t("standings.roundsOne") : t("standings.roundsMany", { n: view.resolved });
  return (
    <section data-standings className="flex flex-col gap-1">
      <Strip view={view} />
      {list === "open" ? (
        <>
          <h3 className="font-medium">{t("round.scores")}</h3>
          <ScoreRows view={view} top={top} />
          <p data-standings-played className="text-sm text-muted">{played}</p>
        </>
      ) : list === "closed" ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{t("round.scores")}</summary>
          <ScoreRows view={view} top={top} />
          <p data-standings-played className="text-sm text-muted">{played}</p>
        </details>
      ) : null}
    </section>
  );
}
