// The felt's central pool (#164; LLD 7 section 7.1a, Scenes submitting, judging and result): a seat-less row of cards, face down
// while submitting and face-up in reveal order while judging, or the winning card of the last result. Decorative: the felt is
// aria-hidden, so nothing here is read out. #197: face-up cards are text-free red shapes with an empty CSS-only mark; the
// screen's reveal list carries the words. It stays inside the entry: a lazy split measured 2 KB worse (Vite de-merged shared
// chunks and modulepreloaded them), and the entry is 299,961 B against 300 KB (LLD 7 section 10.1, #194/#196/#197). `Pool.tsx`
// and `ResultScene.tsx` are the two allowlisted parts of `table/` that read the game store, and only for `rounds/{resolved}`.
import { useGame } from "../game/GameSession";
import type { PoolCard } from "./selectTable";

const CARD = "h-9 w-6 shrink-0 rounded-md border border-card-red-text bg-card-red";
const FACE_UP = `${CARD} flex items-center justify-center`;
const WINNER = "flex h-20 w-14 shrink-0 items-center justify-center overflow-hidden rounded-t-[14px] rounded-b-md border-2 border-card-red-text bg-card-red p-1 text-center text-[9px] leading-[10px] text-card-red-text";

/**
 * `resolved` is the last resolved round; its doc gives the winning card (`winnerCardId` and its text), drawn only between rounds
 * when the pool is empty. It never carries a seat, so nothing pairs a pool card with a player; the result toast is the accessible copy.
 */
export function Pool({ cards, faceDown, resolved }: { cards: PoolCard[]; faceDown: number; resolved: number }) {
  const roundDoc = useGame((s) => (resolved === 0 ? null : s.rounds.get(resolved) ?? null));
  const winner = roundDoc === null ? null : roundDoc.plays.find((p) => p.cardId === roundDoc.winnerCardId) ?? null;
  const result = roundDoc !== null && winner?.text != null && cards.length === 0 && faceDown === 0 ? { submissionId: roundDoc.winnerCardId, text: winner.text } : null;
  return (
    <>
      <div data-layer="result" data-active={result !== null} hidden />
      {result !== null ? (
        <div data-result-card={result.submissionId} className={WINNER}>
          <span className="line-clamp-6">{result.text}</span>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-1">
          {cards.length > 0
            ? cards.map((card) => (
                <div key={card.submissionId} data-pool-card={card.submissionId} className={FACE_UP}>
                  <span aria-hidden="true" className="h-1 w-3 rounded-full bg-card-red-text" />
                </div>
              ))
            : Array.from({ length: faceDown }, (_, i) => <div key={i} data-pool-card="" data-pool-facedown data-pose="card" className={CARD} />)}
        </div>
      )}
    </>
  );
}
