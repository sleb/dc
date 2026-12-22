// The felt's round result frame (#226; LLD 7 section 7.1a, Scene result), rendered inside the lazy Sheets chunk so the
// entry keeps its budget. Pure view of the resolved round doc projection passed by `Pool`: the gold-framed, tilted, lifted
// winning card wrapping the calibrated text, the paired green mini card, the owner caption and (under reduced motion) seven
// static coloured sparkles. Decorative: the felt is aria-hidden; the screens' reveal and the result toast carry the words.
import { h } from "../i18n/lazyCopy";
import { RESULT_LAYOUT, resultGreenFontPx, type ResultSparkleColour } from "./resultLayout";
import { feltGreenRadius, type Density } from "./slots";
import { useReducedMotion } from "./useReducedMotion";

type FrameDoc = { winnerCardId: string; green: { text: string | null }; plays: ReadonlyArray<{ playerId: string; cardId: string; text: string | null }> };
const SPARKLE: Record<ResultSparkleColour, string> = { gold: "bg-result-gold", red: "bg-card-red", green: "bg-card-green", blue: "bg-sparkle-blue" };

export function ResultFrame({ doc, names, density }: { doc: FrameDoc | null; names: Readonly<Record<string, string>>; density: Density }) {
  const reduced = useReducedMotion();
  if (doc === null) return null;
  const removed = h("result.cardRemoved");
  const won = doc.plays.find((p) => p.cardId === doc.winnerCardId) ?? null;
  const ownerId = won?.playerId ?? null;
  const result = { submissionId: doc.winnerCardId, text: won?.text ?? removed, greenText: doc.green.text ?? removed, ownerName: ownerId === null ? null : names[ownerId] ?? null };
  const L = RESULT_LAYOUT[density];
  const rad = (L.card.tiltDeg * Math.PI) / 180;
  const rotW = L.card.w * Math.abs(Math.cos(rad)) + L.card.h * Math.abs(Math.sin(rad));
  const rotH = L.card.h * Math.abs(Math.cos(rad)) + L.card.w * Math.abs(Math.sin(rad));
  const winW = Math.ceil(rotW);
  const groupW = L.green.w + L.gapPx + winW;
  const capInnerW = groupW - 2 * L.caption.borderPx - 2 * L.caption.padXPx;
  const capPerLine = Math.floor(capInnerW / L.caption.fontPx);
  const capLines = Math.max(2, Math.ceil([...(result.ownerName ?? "")].length / capPerLine));
  const capH = capLines * L.caption.leadingPx + 2 * L.caption.borderPx;
  const winH = rotH + L.card.liftPx + L.caption.gapPx + capH;
  const cardLeft = L.green.w + L.gapPx + (winW - L.card.w) / 2;
  const cardTop = L.card.liftPx + (rotH - L.card.h) / 2;
  const captionTop = rotH + L.card.liftPx + L.caption.gapPx;
  const greenRadius = feltGreenRadius(L.green.w);
  const greenFont = resultGreenFontPx(result.greenText, density);
  return (
    <div data-result-group style={{ width: groupW, height: winH }} className="relative mx-auto">
      <div
        data-result-green
        aria-hidden="true"
        style={{ width: L.green.w, height: L.green.h, left: 0, top: (winH - L.green.h) / 2, borderRadius: `${greenRadius.top}px ${greenRadius.top}px ${greenRadius.bottom}px ${greenRadius.bottom}px`, padding: L.green.padPx, fontSize: greenFont, lineHeight: `${greenFont + 1}px` }}
        className="absolute flex items-center justify-center bg-card-green text-center text-card-green-text [overflow-wrap:anywhere]"
      >
        <span className="[overflow-wrap:anywhere]">{result.greenText}</span>
      </div>
      {reduced && (
        <div aria-hidden="true" style={{ left: L.green.w + L.gapPx + (winW - rotW) / 2, top: 0, width: rotW, height: rotH }} className="pointer-events-none absolute">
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
        style={{ width: L.card.w, height: L.card.h, left: cardLeft, top: cardTop, padding: L.card.framePx, transform: `translateY(-${L.card.liftPx}px) rotate(${L.card.tiltDeg}deg)`, boxShadow: `0 ${L.card.shadowPx}px 0 var(--color-tile-frame)` }}
        className="absolute flex items-center justify-center rounded-md bg-result-gold [overflow-wrap:anywhere]"
      >
        <span
          style={{ padding: L.card.padPx, fontSize: L.card.fontPx, lineHeight: `${L.card.leadingPx}px` }}
          className="flex h-full w-full items-center justify-center rounded-sm bg-card-red text-card-red-text [overflow-wrap:anywhere]"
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
            {h("result.owner", { name: result.ownerName })}
          </span>
        </div>
      )}
    </div>
  );
}
