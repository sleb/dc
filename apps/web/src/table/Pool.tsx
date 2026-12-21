// The felt's central pool (#164; LLD 7 section 7.1a, Scenes submitting, judging and result): a seat-less row of cards, face down
// while submitting with the viewer's own play face-up (CARD/FACE_UP shape + Yours tag, #238), face-up in reveal order while judging,
// or the winning card of the last result. Decorative: the felt is aria-hidden, so nothing here is read out. #197/#238: face-up
// cards are text-free red shapes with an empty CSS-only mark; the screen's reveal list and Submitted callout carry the words. #198: the between-rounds winning card is centred in the pool, clear of every seat
// (full 164x38, compact 112x64, 6/6 px text) and wraps the full 80-codepoint text with [overflow-wrap:anywhere] alone (no
// break-all, clamp, truncate or overflow-hidden); it keeps [data-result-card], [data-pool-card], data-pool-facedown and the
// winnerLift target. It stays inside the entry: a lazy split measured 2 KB worse (Vite de-merged shared chunks and
// modulepreloaded them), and the entry sits under the 300 KB cap (LLD 7 section 10.1, #194/#196/#197/#198/#199/#200). `Pool.tsx`
// and `ResultScene.tsx` are the two allowlisted parts of `table/` that read the game store, and only for `rounds/{resolved}`.
import { useEffect, useState } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { RESULT_TOAST_MS } from "../lib/resultToast";
import type { PoolCard, PoolOwn } from "./selectTable";
import type { Density } from "./slots";

const CARD = "h-9 w-6 shrink-0 rounded-md border border-card-red-text bg-card-red";
const FACE_UP = `${CARD} flex items-center justify-center`;
const YOURS = "whitespace-nowrap rounded-full bg-seat py-0.5 font-semibold leading-none text-fg";
const WINNER = "flex shrink-0 items-center justify-center rounded-t-[14px] rounded-b-md border border-card-red-text bg-card-red p-px text-center text-[6px] leading-none text-card-red-text [overflow-wrap:anywhere]";
const WINNER_SIZE: Record<Density, string> = { full: "h-[38px] w-[164px]", compact: "h-16 w-28" };

/**
 * `resolved` is the last resolved round; its doc gives the winning card (`winnerCardId` and its text), drawn only between rounds
 * when the pool is empty. It never carries a seat, so nothing pairs a pool card with a player; the result toast is the accessible copy.
 */
export function Pool({ cards, own, faceDown, resolved, density }: { cards: PoolCard[]; own: PoolOwn | null; faceDown: number; resolved: number; density: Density }) {
  const roundDoc = useGame((s) => (resolved === 0 ? null : s.rounds.get(resolved) ?? null));
  const winner = roundDoc === null ? null : roundDoc.plays.find((p) => p.cardId === roundDoc.winnerCardId) ?? null;
  const drawn = roundDoc !== null && cards.length === 0 && own === null && faceDown === 0;
  // #241: the card lives RESULT_TOAST_MS after it is first drawn for this `resolved` (reconnect included, reduced motion too);
  // no view field separates the result moment from the next round, so the lifetime is a clock. The first play clears it as before.
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!drawn) return;
    const id = setTimeout(() => setExpired(resolved), RESULT_TOAST_MS);
    return () => clearTimeout(id);
  }, [drawn, resolved]);
  const result = roundDoc !== null && drawn && expired !== resolved ? { submissionId: roundDoc.winnerCardId, text: winner?.text ?? t("result.cardRemoved") } : null;
  return (
    <>
      <div data-layer="result" data-active={result !== null} hidden />
      {result !== null ? (
        <div className="flex items-center justify-center">
          <div data-result-card={result.submissionId} className={`${WINNER} ${WINNER_SIZE[density]}`}>
            <span>{result.text}</span>
          </div>
        </div>
      ) : (
        <div className={`flex items-center justify-center ${own !== null && density === "compact" ? "gap-0.5" : "gap-1"}`}>
          {cards.length > 0
            ? cards.map((card) => (
                <div key={card.submissionId} data-pool-card={card.submissionId} className={FACE_UP}>
                  <span aria-hidden="true" className="h-1 w-3 rounded-full bg-card-red-text" />
                </div>
              ))
            : Array.from({ length: faceDown + (own === null ? 0 : 1) }, (_, i) =>
                own !== null && i === own.index ? (
                  <div key={`own-${i}`} className={`flex items-center ${density === "compact" ? "relative" : "gap-1"}`}>
                    <div data-pool-card="" data-pool-own data-pose="card" className={FACE_UP}>
                      <span aria-hidden="true" className="h-1 w-3 rounded-full bg-card-red-text" />
                    </div>
                    <span data-yours className={`${YOURS} ${density === "compact" ? "absolute bottom-0.5 left-1/2 -translate-x-1/2 px-0.5 text-[8px]" : "px-2 text-[10px]"}`}>{t("card.yours")}</span>
                  </div>
                ) : (
                  <div key={`back-${i}`} data-pool-card="" data-pool-facedown data-pose="card" className={CARD} />
                ),
              )}
        </div>
      )}
    </>
  );
}
