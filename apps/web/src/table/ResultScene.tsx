// The over result presentation (#192, #227; LLD 7 section 7.1a, Scenes over and result): rendered in the over's one centred
// column instead of the felt and seat list. It receives the result model as props (never the view), and reads only
// `rounds/{resolved}` for the winning-card panel on FINISHED. The podium is decorative; the ranked `<ol>` is the single
// accessible copy of ranks, names, scores and the viewer marker. No heading elements live here, so Over's h1 stays first.
import { useGame } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import type { TableModel } from "./selectTable";
import "../styles/over.css";

const STILL: AvatarState = { expression: "neutral", oneShot: null, loop: "still", pose: "still" };
type Medal = "gold" | "silver" | "bronze";
/** Podium rank index -> medal, step height (px) and avatar size (px): the mockup's gold 90, silver 66, bronze 48 and 40/34/34. */
const STEP: readonly { medal: Medal; height: number; avatar: number }[] = [
  { medal: "gold", height: 90, avatar: 40 },
  { medal: "silver", height: 66, avatar: 34 },
  { medal: "bronze", height: 48, avatar: 34 },
];

export function ResultScene({ model, active = true }: { model: TableModel; active?: boolean }) {
  const { ended, result, resolved } = model;
  const rows = result.rows;
  const roundDoc = useGame((s) => (active && !ended && resolved ? s.rounds.get(resolved) : null));
  if (!active) return null;
  // Podium step indices in 2-1-3 order; with fewer than three players, the available steps only.
  const podium = [1, 0, 2].filter((i) => rows[i]);
  const winningPlay = roundDoc?.plays.find((p) => p.cardId === roundDoc.winnerCardId);
  const removed = h("result.cardRemoved");
  // The owner comes from the resolved round doc's winning play row; without a matching play, fall back to the projected
  // winner name so the owner text (and the winnerOwner motion target) is always in the DOM once the doc arrives.
  const ownerName = rows.find((r) => r.id === winningPlay?.playerId)?.name ?? result.winnerName;
  const top = Math.max(0, ...rows.map((r) => r.score));
  const rounds = resolved === 1 ? h("standings.roundsOne") : h("standings.roundsMany", { n: resolved });
  const winningLabel = resolved > 0 ? h("over.winningCardRound", { n: resolved }) : h("over.winningCard");

  return (
    <section data-result-scene data-phase={ended ? "ended" : "finished"} aria-label={h("over.title")} className="result-scene">
      {ended ? (
        <p className="result-ended">{h("over.endedBody")}</p>
      ) : (
        result.winnerName && <p data-result-winner className="result-winner font-semibold">{h("over.winner", { name: result.winnerName })}</p>
      )}
      <div className="result-podium-wrap">
        <div data-result-podium aria-hidden="true" className="result-podium">
          {podium.map((i) => {
            const row = rows[i]!;
            const step = STEP[i]!;
            return (
              <div key={row.id} data-result-step={step.medal} className="result-step">
                <span className="result-place">{h("over.rank", { rank: i + 1 })}</span>
                <Avatar id={row.id} size={step.avatar} state={STILL} />
                <b className="result-step-name font-mono [overflow-wrap:anywhere]">{row.name}</b>
                <div data-result-step-slot={step.medal} style={{ height: step.height }} className="result-slot">
                  {row.score}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {!ended && (
        <div data-result-winning className="result-panel result-winning">
          <p className="result-label">{winningLabel}</p>
          {roundDoc && (
            <div className="result-cards">
              <div data-card data-kind="green" data-shape="pill" className="result-mini result-mini-green bg-card-green text-card-green-text [hyphens:auto] [overflow-wrap:anywhere]">
                <span data-card-text>{roundDoc.green.text ?? removed}</span>
              </div>
              <span aria-hidden="true" className="result-arrow">{"→"}</span>
              <div data-result-card={roundDoc.winnerCardId} data-card data-kind="red" data-shape="rounded" className="result-mini result-mini-red bg-card-red text-card-red-text [hyphens:auto] [overflow-wrap:anywhere]">
                <span data-card-text>{winningPlay?.text ?? removed}</span>
              </div>
            </div>
          )}
          {roundDoc && ownerName && <p data-winner-owner className="result-owner">{h("over.winningOwner", { name: ownerName })}</p>}
        </div>
      )}
      <div data-result-standings className="result-panel result-standings">
        <ol aria-label={h("over.finalStandings")} className="result-rows">
          {rows.map((row, i) => {
            const width = top > 0 ? (row.score / top) * 100 : 0;
            return (
              <li key={row.id} data-result-row={row.id} className="result-row">
                <span className="result-rank">{h("over.rank", { rank: i + 1 })}</span>
                <span data-result-name className="result-row-name [overflow-wrap:anywhere]">
                  {row.name}{row.isViewer && ` ${t("table.you")}`}
                </span>
                <span aria-hidden="true" className="result-bar-track">
                  <span data-result-bar style={{ width: `${width}%` }} className="result-bar-fill" />
                </span>
                <span data-score className="result-score">{t("table.points", { n: row.score })}</span>
              </li>
            );
          })}
        </ol>
        <p className="result-rounds">{rounds}</p>
      </div>
    </section>
  );
}
