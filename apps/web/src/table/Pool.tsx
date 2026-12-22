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
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { tableResult, useResultExpired } from "./resultView";
import type { PoolCard, PoolOwn } from "./selectTable";
import { feltGreenRadius, RESULT_LAYOUT, type Density, type ResultSparkleColour } from "./slots";
import { useReducedMotion } from "./useReducedMotion";

const CARD = "h-9 w-6 shrink-0 rounded-md border border-card-red-text bg-card-red";
const FACE_UP = `${CARD} flex items-center justify-center`;
const YOURS = "whitespace-nowrap rounded-full bg-seat py-0.5 font-semibold leading-none text-fg";
const WINNER = "absolute flex shrink-0 items-center justify-center rounded-md bg-result-gold p-[3px] text-center [overflow-wrap:anywhere]";
const SPARKLE: Record<ResultSparkleColour, string> = { gold: "bg-result-gold", red: "bg-card-red", green: "bg-card-green", blue: "bg-sparkle-blue" };

/**
 * `resolved` is the last resolved round; its doc gives the winning card (`winnerCardId` and its text), the paired green card
 * and the winning play's player id, drawn only between rounds when the pool is empty. It never carries a seat, so nothing pairs
 * a pool card with a player; the result toast is the accessible copy.
 */
export function Pool({ cards, own, faceDown, resolved, density, names }: { cards: PoolCard[]; own: PoolOwn | null; faceDown: number; resolved: number; density: Density; names: Readonly<Record<string, string>> }) {
  const roundDoc = useGame((s) => (resolved === 0 ? null : s.rounds.get(resolved) ?? null));
  const reduced = useReducedMotion();
  const resultData = tableResult(roundDoc, names, t("result.cardRemoved"));
  const drawn = roundDoc !== null && cards.length === 0 && own === null && faceDown === 0;
  // #241: the card lives RESULT_TOAST_MS after it is first drawn for this `resolved` (reconnect included, reduced motion too);
  // no view field separates the result moment from the next round, so the lifetime is a clock. The first play clears it as before.
  const expired = useResultExpired(drawn, resolved);
  const result = drawn && !expired ? resultData : null;
  const L = RESULT_LAYOUT[density];
  const rad = (L.card.tiltDeg * Math.PI) / 180;
  const rotW = L.card.w * Math.abs(Math.cos(rad)) + L.card.h * Math.abs(Math.sin(rad));
  const rotH = L.card.h * Math.abs(Math.cos(rad)) + L.card.w * Math.abs(Math.sin(rad));
  const winW = Math.ceil(rotW);
  const groupW = L.green.w + L.gapPx + winW;
  const capInnerW = groupW - 2 * L.caption.borderPx - 2 * L.caption.padXPx;
  const capPerLine = Math.floor(capInnerW / L.caption.fontPx);
  const capLines = Math.max(2, Math.ceil([...(result?.ownerName ?? "")].length / capPerLine));
  const capH = capLines * L.caption.leadingPx + 2 * L.caption.borderPx;
  const winH = rotH + L.card.liftPx + L.caption.gapPx + capH;
  const cardLeft = L.green.w + L.gapPx + (winW - L.card.w) / 2;
  const cardTop = L.card.liftPx + (rotH - L.card.h) / 2;
  const captionTop = rotH + L.card.liftPx + L.caption.gapPx;
  const greenRadius = feltGreenRadius(L.green.w);
  return (
    <>
      <div data-layer="result" data-active={result !== null} hidden />
      {result !== null ? (
        <div data-result-group style={{ width: groupW, height: winH }} className="relative mx-auto">
          <div
            data-result-green
            aria-hidden="true"
            style={{ width: L.green.w, height: L.green.h, left: 0, top: (winH - L.green.h) / 2, borderRadius: `${greenRadius.top}px ${greenRadius.top}px ${greenRadius.bottom}px ${greenRadius.bottom}px`, padding: L.green.padPx, fontSize: L.green.fontPx, lineHeight: `${L.green.leadingPx}px` }}
            className="absolute flex items-center justify-center bg-card-green text-center text-card-green-text [overflow-wrap:anywhere]"
          >
            <span>{result.greenText}</span>
          </div>
          {reduced && (
            <div aria-hidden="true" style={{ left: L.green.w + L.gapPx, top: 0, width: winW, height: winH }} className="pointer-events-none absolute">
              {L.sparkles.map((s, i) => (
                <span
                  key={i}
                  data-result-sparkle
                  aria-hidden="true"
                  style={{ left: `${s.leftPct}%`, top: `${s.topPct}%`, width: L.sparklePx, height: L.sparklePx }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 ${SPARKLE[s.colour]}`}
                />
              ))}
            </div>
          )}
          <div
            data-result-card={result.submissionId}
            style={{ width: L.card.w, height: L.card.h, left: cardLeft, top: cardTop }}
            className={`${WINNER} bg-result-gold -rotate-3 ${L.card.liftPx <= 2 ? "-translate-y-0.5" : "-translate-y-1"} shadow-[0_3px_0_var(--color-tile-frame)] [overflow-wrap:anywhere]`}
          >
            <span
              style={{ padding: L.card.padPx, fontSize: L.card.fontPx, lineHeight: `${L.card.leadingPx}px` }}
              className="flex h-full w-full items-center justify-center rounded-sm bg-card-red text-center text-card-red-text [overflow-wrap:anywhere]"
            >
              {result.text}
            </span>
          </div>
          {result.ownerName !== null && (
            <div style={{ left: 0, top: captionTop, width: groupW, height: capH }} className="absolute flex justify-center">
              <span
                data-result-owner
                style={{ fontSize: L.caption.fontPx, lineHeight: `${L.caption.leadingPx}px` }}
                className="max-w-full rounded-sm border-2 border-fg bg-seat px-1 text-center font-mono text-fg [overflow-wrap:anywhere]"
              >
                {t("result.owner", { name: result.ownerName })}
              </span>
            </div>
          )}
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
