// The over result presentation (#192; LLD 7 section 7.1a, Scenes over and result): rendered inside the table box on the
// single-layer over base instead of the felt and seat list. It receives the result model as props (never the view), and reads
// only `rounds/{resolved}` for the winning-card block on FINISHED. The podium is decorative; the ranked `<ol>` is the single
// accessible copy of ranks, names, scores and the viewer marker. No heading elements live here, so Over's h1 stays first.
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { Card } from "../ui/Card";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import type { TableModel } from "./selectTable";

const CELL = "relative col-start-1 row-start-3 flex w-full max-w-[30rem] flex-col gap-3 justify-self-center rounded-lg border border-muted p-3 landscape:col-start-2";
/** Decorative podium portraits are still frames: no idle loop, one-shot or motion on the over base (#192). */
const STILL: AvatarState = { expression: "neutral", oneShot: null, loop: "still", pose: "still" };

export function ResultScene({ model }: { model: TableModel }) {
  const { ended, result, resolved } = model;
  const roundDoc = useGame((s) => (!ended && resolved !== 0 ? s.rounds.get(resolved) ?? null : null));
  const ranked = result.rows.map((row, i) => ({ row, rank: i + 1 }));
  // Podium steps 2-1-3; with fewer than three players, the available steps only.
  const podium = ranked.length >= 3 ? [ranked[1]!, ranked[0]!, ranked[2]!] : ranked.length === 2 ? [ranked[1]!, ranked[0]!] : ranked;
  const played = resolved === 1 ? t("standings.roundsOne") : t("standings.roundsMany", { n: resolved });
  const winningPlay = roundDoc === null ? null : roundDoc.plays.find((p) => p.cardId === roundDoc.winnerCardId) ?? null;
  const winningText = winningPlay?.text ?? t("result.cardRemoved");
  const greenText = roundDoc === null ? null : roundDoc.green.text ?? t("result.cardRemoved");
  // The owner comes from the resolved round doc's winning play; the name from the ranked players list.
  const ownerId = winningPlay?.playerId ?? null;
  const ownerName = ownerId === null ? result.winnerName : result.rows.find((r) => r.id === ownerId)?.name ?? null;

  return (
    <section data-result-scene data-phase={ended ? "ended" : "finished"} aria-label={t("over.title")} className={CELL}>
      {!ended && result.winnerName !== null && <p data-result-winner className="text-lg font-semibold">{t("over.winner", { name: result.winnerName })}</p>}
      {ended && <p data-result-ended className="font-medium">{t("over.endedBody")}</p>}
      <div data-result-podium aria-hidden="true" className="flex items-end justify-center gap-3">
        {podium.map(({ row, rank }) => (
          <div key={row.id} data-result-podium-entry={row.id} className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-lg border border-muted bg-seat p-2 text-center text-fg">
            <Avatar id={row.id} size={rank === 1 ? 32 : 24} state={STILL} />
            <span className="text-xs font-semibold">{t("over.rank", { rank })}</span>
            <span className="max-w-full break-all text-xs font-medium">{row.name}</span>
            <span className="text-xs text-muted">{t("table.points", { n: row.score })}</span>
          </div>
        ))}
      </div>
      <ol aria-label={t("over.finalStandings")} className="flex flex-col gap-1">
        {ranked.map(({ row, rank }) => (
          <li key={row.id} data-result-row={row.id} className="flex min-h-11 items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <span data-result-rank className="text-sm text-muted">{t("over.rank", { rank })}</span>
              <span data-name className="break-all">{row.name}</span>
              {row.isViewer && <span className="text-sm text-muted">{t("table.you")}</span>}
            </span>
            <span data-score className="font-semibold">{t("table.points", { n: row.score })}</span>
          </li>
        ))}
      </ol>
      <p data-result-rounds className="text-sm text-muted">{played}</p>
      {!ended && (
        <div data-result-winning-card data-loading={roundDoc === null ? "true" : undefined} aria-busy={roundDoc === null || undefined} className="flex flex-col gap-2 rounded-lg border border-muted p-3">
          <p className="font-medium">{t("over.winningCard")}</p>
          {roundDoc === null ? (
            <div aria-hidden="true" className="h-[88px] rounded-lg bg-muted/20" />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Card kind="green" text={greenText!} />
                <div data-result-card={roundDoc.winnerCardId}>
                  <Card kind="red" text={winningText} />
                </div>
              </div>
              {ownerName !== null && <p data-winner-owner>{t("over.winningOwner", { name: ownerName })}</p>}
            </>
          )}
        </div>
      )}
    </section>
  );
}
