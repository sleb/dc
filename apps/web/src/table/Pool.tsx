// The felt's central pool (#164; LLD 7 section 7.1a, Scenes submitting, judging and result): a pure view of props, a seat-less
// row of identical face-down backs while submitting (#253), face-up in reveal order while judging, or the round result frame
// lazily mounted from the existing `Sheets` chunk (#226: the gold-framed tilted winning card, paired green mini card, owner
// caption and sparkles, with layout in `resultLayout.ts`). Decorative: the felt is aria-hidden, so nothing here is read out.
// Face-up cards are text-free red shapes with an empty CSS-only mark; the screen's reveal list and Submitted callout carry the
// words. `TableScene.tsx` is the live reader of `rounds/{resolved}` and passes the resolved doc and public player names here;
// `ResultFrame.tsx` keeps [data-result-card], [data-result-group], [data-result-green] and [data-result-owner], wraps the full
// text with [overflow-wrap:anywhere] alone and never clamps, truncates or hides overflow.
import { lazy, Suspense } from "react";
import type { PoolCard } from "./selectTable";
import type { Density } from "./slots";

const ResultFrame = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.ResultFrame })));

const CARD = "h-9 w-6 shrink-0 rounded-md border border-card-red-text bg-card-red";
const FACE_UP = `${CARD} flex items-center justify-center`;

/**
 * `resolved` is the last resolved round; its doc gives the winning card (`winnerCardId` and its text), the paired green card
 * and the winning play's player id, drawn only between rounds when the pool is empty. It never carries a seat, so nothing pairs
 * a pool card with a player; the result toast is the accessible copy.
 */
export function Pool({ cards, faceDown, density, resultDoc, names }: { cards: PoolCard[]; faceDown: number; density: Density; resultDoc: { winnerCardId: string; green: { text: string | null }; plays: ReadonlyArray<{ playerId: string; cardId: string; text: string | null }> } | null; names: Readonly<Record<string, string>> }) {
  return (
    <>
      <div data-layer="result" data-active={resultDoc !== null} hidden />
      <Suspense fallback={null}><ResultFrame doc={resultDoc} names={names} density={density} /></Suspense>
      {resultDoc === null && (
        <div className={`flex items-center justify-center ${faceDown > 0 && density === "compact" ? "gap-0.5" : "gap-1"}`}>
          {cards.length > 0
            ? cards.map((card) => (
                <div key={card.submissionId} data-pool-card={card.submissionId} className={FACE_UP}>
                  <span aria-hidden="true" className="h-1 w-3 rounded-full bg-card-red-text" />
                </div>
              ))
            : Array.from({ length: faceDown }, (_, i) => (
                <div key={`back-${i}`} data-pool-card="" data-pool-facedown data-pose="card" className={CARD} />
              ))}
        </div>
      )}
    </>
  );
}
