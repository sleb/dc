// The over result presentation (#192; LLD 7 section 7.1a, Scenes over and result): rendered inside the table box on the
// single-layer over base instead of the felt and seat list. It receives the result model as props (never the view), and reads
// only `rounds/{resolved}` for the winning-card block on FINISHED. The podium is decorative; the ranked `<ol>` is the single
// accessible copy of ranks, names, scores and the viewer marker. No heading elements live here, so Over's h1 stays first.
import { useGame } from "../game/GameSession";
import { h } from "../i18n/lazyCopy";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import type { TableModel } from "./selectTable";
import { TABLE_BOX_CELL } from "./slots";

const CELL = TABLE_BOX_CELL;
const STILL: AvatarState = { expression: "neutral", oneShot: null, loop: "still", pose: "still" };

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

  return (
    <section data-result-scene data-phase={ended ? "ended" : "finished"} aria-label={h("over.title")} className={CELL}>
      {ended ? h("over.endedBody") : result.winnerName && h("over.winner", { name: result.winnerName })}
      <div data-result-podium aria-hidden="true">
        {podium.map((i) => {
          const row = rows[i]!;
          return (
            <div key={row.id}>
              <Avatar id={row.id} size={i === 0 ? 32 : 24} state={STILL} />
              {h("over.rank", { rank: i + 1 })} {row.name} · {t("table.points", { n: row.score })}
            </div>
          );
        })}
      </div>
      <ol aria-label={h("over.finalStandings")}>
        {rows.map((row, i) => (
          <li key={row.id} data-result-row={row.id}>
            {h("over.rank", { rank: i + 1 })} {row.name}{row.isViewer && ` ${t("table.you")}`} <span data-score>{t("table.points", { n: row.score })}</span>
          </li>
        ))}
      </ol>
      {resolved === 1 ? h("standings.roundsOne") : h("standings.roundsMany", { n: resolved })}
      {!ended && (
        <div>
          {h("over.winningCard")}
          {roundDoc && (
            <div>
              <Card kind="green" text={roundDoc.green.text ?? removed} />
              <div data-result-card={roundDoc.winnerCardId}>
                <Card kind="red" text={winningPlay?.text ?? removed} />
              </div>
              {ownerName && <p data-winner-owner>{h("over.winningOwner", { name: ownerName })}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
