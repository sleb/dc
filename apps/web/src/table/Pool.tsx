// The felt's central pool (#164; LLD 7 section 7.1a, Scenes submitting, judging and result): a seat-less row of cards, face down
// while submitting with the viewer's own play face-up (CARD/FACE_UP shape + Yours tag, #238), face-up in reveal order while judging,
// or the round result frame: the gold-framed, tilted, lifted winning card with the paired green mini card, the owner caption and
// seven coloured sparkles (#226). Decorative: the felt is aria-hidden, so nothing here is read out. Face-up cards are text-free red
// shapes with an empty CSS-only mark; the screen's reveal list and Submitted callout carry the words. The result layout comes from
// `RESULT_LAYOUT` in slots.ts, wraps the full 80-codepoint text with [overflow-wrap:anywhere] alone (no break-all, clamp, truncate
// or overflow-hidden), keeps [data-result-card] on the winning red card and [data-result-group]/[data-result-green]/
// [data-result-owner] hooks. It stays inside the entry: a lazy split measured 2 KB worse (Vite de-merged shared chunks and
// modulepreloaded them), and the entry sits under the 300 KB cap (LLD 7 section 10.1). `Pool.tsx` and `ResultScene.tsx` are the
// two allowlisted parts of `table/` that read the game store, and only for `rounds/{resolved}`.
import { lazy, Suspense } from "react";
import { t } from "../i18n/t";
import type { PoolCard, PoolOwn } from "./selectTable";
import type { Density } from "./slots";

const ResultFrame = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.ResultFrame })));

const CARD = "h-9 w-6 shrink-0 rounded-md border border-card-red-text bg-card-red";
const FACE_UP = `${CARD} flex items-center justify-center`;
const YOURS = "whitespace-nowrap rounded-full bg-seat py-0.5 font-semibold leading-none text-fg";

/**
 * `resolved` is the last resolved round; its doc gives the winning card (`winnerCardId` and its text), the paired green card
 * and the winning play's player id, drawn only between rounds when the pool is empty. It never carries a seat, so nothing pairs
 * a pool card with a player; the result toast is the accessible copy.
 */
export function Pool({ cards, own, faceDown, density, resultDoc, names }: { cards: PoolCard[]; own: PoolOwn | null; faceDown: number; density: Density; resultDoc: { winnerCardId: string; green: { text: string | null }; plays: ReadonlyArray<{ playerId: string; cardId: string; text: string | null }> } | null; names: Readonly<Record<string, string>> }) {
  return (
    <>
      <div data-layer="result" data-active={resultDoc !== null} hidden />
      {resultDoc !== null ? (
        <Suspense fallback={null}><ResultFrame doc={resultDoc} names={names} density={density} /></Suspense>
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
