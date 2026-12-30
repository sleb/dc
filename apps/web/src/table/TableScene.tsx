import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useGame } from "../game/GameSession";
import { t } from "../i18n/t";
import { useMotion } from "../motion/useMotion";
import { TableContext } from "../ui/TableContext";
import { avatarStatesFor } from "./avatarState";
import { Pool } from "./Pool";
import { RESULT_TOAST_MS } from "../lib/resultToast";
import { Seat } from "./Seat";
import { avatarTableOf, selectTable } from "./selectTable";
import { useAvatarClock } from "./useAvatarClock";
import { useReducedMotion } from "./useReducedMotion";
import { centreLabelOf, DECK_BACKS, DECK_BOX_PX, DECK_CARD_PX, DECK_GAP_PX, DECK_SHIFT_PX, DECK_STEP_PX, densityFor, FELT_GREEN_RADIUS, feltGreenFontPx, feltGreenHyphens, feltGreenText, GREEN_AREA_FULL_PX, GREEN_AREA_PX, GREEN_TOP, LABEL_BOX_PX, LABEL_TOP, layoutFor, POOL_TOP, POOL_WIDTH, RESULT_TOP, TABLE_BOX_CELL, TABLE_BOX_CELL_BELOW } from "./slots";

// The compact talk bubbles ride the existing lazy Sheets chunk (no new dynamic entry) behind a null fallback, like the talk picker (#203, LLD 7 section 10.1).
const TalkBubbles = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.TalkBubbles })));
const ResultScene = lazy(() => import("../ui/Sheets").then((m) => ({ default: m.ResultScene })));

/** The square table box (#179, #195): fluid 360 to 480 px (the shared `.tbl` cell), so 390 px leaves 15 px side gutters; the felt and the seat list share it. */
const BOX = `relative aspect-square ${TABLE_BOX_CELL}`;
/** The judging screens' box (#201): the same square in the row under the screen. */
const BOX_BELOW = `relative aspect-square ${TABLE_BOX_CELL_BELOW}`;

/**
 * The table scene shell (LLD 7 section 7.1a, #158). Seats around a round felt table in a square box, with the existing screen below it. DOM order
 * is the reading order: the header cell (the top chrome slot, #206, then the header bar with the title and icon links, #228, then the header slot with the standings), the decorative felt, the screen, the Spectating banner,
 * then the seats. The grid places them: the header and banner on top, the felt and seats sharing the table row, the screen
 * under it, or, in landscape, beside it (a 22.5 rem table column on the right), so a short wide viewport keeps the screen's
 * first block above the result toast (measured in `slots.ts`). #192: the over base is single-layer: `ResultScene` replaces the
 * felt and seat list in the over's shared centred column with Over's main (reading order: header, result scene, screen). With no table (no live view, or
 * `table` false) the wrappers are `display: contents`, so the tree is the same and the screen lays out as if bare. #206: the
 * header cell holds the top chrome slot (status row and notices) above the header slot, and the short-landscape media rule
 * moves the cell to column 1 row 1 with the screen below it and the 360 px table cell anchored at the top of column 2. The felt's
 * green area and the pool (6.7) are decorative; the pause and departure layers are inert here (6.8). `playsFirst` (#201, the
 * judgeReveal and judgingWait screens) swaps the two portrait rows only, so the plays sit above the table and the table
 * stays on the page under them; the DOM, and so the reading and Tab order, is unchanged (the felt is aria-hidden and the
 * table holds no focusable element).
 */
export function TableScene({ header, chrome, bar, table = true, playsFirst = false, children }: { header?: ReactNode; chrome?: ReactNode; /** The header bar (#228): title, subtitle and the My seat and Host console icons, between the chrome and the standings. */ bar?: ReactNode; /** False for a screen with no table (unknown); the scene then draws the children alone. */ table?: boolean; playsFirst?: boolean; children: ReactNode }) {
  const view = useGame((s) => s.view);
  const viewsRev = useGame((s) => s.viewsRev);
  const model = useMemo(() => (view === null || !table ? null : selectTable(view)), [view, table]);
  const over = model?.base === "over";
  // #226: the live result frame reads rounds/{resolved} once for the felt result frame, the paired green (standalone green
  // hidden while drawn), the pool position and the winner/judge seat states; a newer view (changed version/viewsRev) clears
  // it, and #241 expires the card after RESULT_TOAST_MS as the fallback.
  const liveResolved = model === null || model.ended ? 0 : model.resolved;
  const roundDoc = useGame((s) => (liveResolved === 0 ? null : s.rounds.get(liveResolved) ?? null));
  const poolEmpty = model !== null && model.pool.faceUp.length === 0 && model.pool.faceDown === 0;
  const viewKey = view === null ? "" : `${view.version}:${viewsRev}`;
  const resultCandidate = model !== null && !over && !model.ended && liveResolved > 0 && poolEmpty;
  const resultView = useRef<{ resolved: number; key: string | null } | null>(null);
  const heldResult = resultView.current;
  const resultEligible = resultCandidate && (heldResult === null || heldResult.resolved !== liveResolved || heldResult.key === viewKey);
  const resultDrawn = resultEligible && roundDoc !== null;
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!resultDrawn) return;
    const id = setTimeout(() => setExpired(liveResolved), RESULT_TOAST_MS);
    return () => clearTimeout(id);
  }, [resultDrawn, liveResolved]);
  useLayoutEffect(() => {
    if (!resultCandidate) return;
    const cur = resultView.current;
    if (cur === null || cur.resolved !== liveResolved) resultView.current = { resolved: liveResolved, key: viewKey };
    else if (cur.key !== viewKey) resultView.current = { resolved: liveResolved, key: null };
  }, [resultCandidate, liveResolved, viewKey]);
  const resultDoc = resultDrawn && expired !== liveResolved ? roundDoc : null;
  const winningPlay = resultDoc === null ? null : resultDoc.plays.find((p) => p.cardId === resultDoc.winnerCardId) ?? null;
  const winnerId = winningPlay?.playerId ?? resultDoc?.winnerId ?? null;
  const judgeId = resultDoc?.judgeId ?? null;
  const density = densityFor(model?.n ?? 0);
  const layout = model === null ? [] : layoutFor(model.n, model.viewerSlot);
  const label = model === null ? null : centreLabelOf(model.base, model.seats, model.roomCode, model.viewerIsHost);
  // 6.9's G6: at full density the green card is smaller and higher so the pool below it clears the viewer seat; compact keeps 6.6's.
  const greenArea = density === "full" ? GREEN_AREA_FULL_PX : GREEN_AREA_PX;
  const deckLeft = greenArea.w / 2 + DECK_GAP_PX + DECK_BOX_PX.w / 2;
  const { top, bottom } = FELT_GREEN_RADIUS[density];
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const skip = useMotion(root, layer);
  const reduced = useReducedMotion();
  const snapshot = useMemo(() => (model === null ? null : avatarTableOf(model)), [model]);
  const previousAvatars = useRef<ReturnType<typeof avatarTableOf> | null>(null);
  const still = reduced || Boolean(model?.layers.includes("pause"));
  const avatarLoops = useAvatarClock(snapshot, still);
  const avatarStates = useMemo(
    () => (snapshot === null ? null : avatarStatesFor(previousAvatars.current, snapshot, still, avatarLoops ?? undefined)),
    [snapshot, still, avatarLoops],
  );
  useLayoutEffect(() => {
    if (snapshot !== previousAvatars.current) previousAvatars.current = snapshot;
  }, [snapshot]);
  // The pause dims the felt, each avatar and each played outline by opacity only (Scene pause). On the single-layer over base
  // (#192) there is no felt or seat list: ResultScene sits in the over's centred column instead.
  const paused = model?.layers.includes("pause") ?? false;
  const box = playsFirst ? BOX_BELOW : BOX;
  // `GameBody` always mounts this, so the scene wrapper (and any child of the same type) keeps its tree position across keys;
  // only the siblings around the screen come and go.
  return (
    <TableContext value={model !== null}>
      <div ref={root} {...skip} {...(model !== null && { "data-table-scene": "", "data-base": model.base })} className={model === null ? "contents" : `mx-auto grid w-full flex-1 max-w-4xl landscape:max-w-6xl landscape:grid-cols-[minmax(0,1fr)_22.5rem] landscape:grid-rows-[auto_auto_1fr] landscape:pr-4 ${playsFirst ? "content-start" : "grid-rows-[auto_auto_auto_1fr]"}`}>
        {model !== null && (chrome !== undefined || bar !== undefined || header !== undefined) && (
          <div data-scene-header className="col-start-1 row-start-1 landscape:col-span-2">
            {chrome}
            {bar}
            {header !== undefined && <div data-scene-header-slot className="px-4">{header}</div>}
          </div>
        )}
        {model !== null && over && <Suspense fallback={null}><ResultScene model={model} active /></Suspense>}
        {model !== null && !over && <Suspense fallback={null}><ResultScene model={model} active={false} /></Suspense>}
        {model !== null && !over && (
          <div data-felt aria-hidden="true" className={box}>
            {/* The felt's surface and edge are the decorative part, so the pause dims only this layer (6.9 ruling 1); the green
                card (its text must not composite below 4.5:1) and the pool below keep full opacity (#197: pool cards are text-free). */}
            <div data-felt-surface className={`absolute inset-0 rounded-full border-4 border-felt-edge bg-felt ${paused ? "opacity-50" : ""}`} />
            {/* #232: the decorative centre label in lobby/writing only (aria-hidden, no tab stop); the screen's text is accessible. */}
            {label !== null && (
              <div data-area="label" aria-hidden="true" style={{ width: LABEL_BOX_PX.w, height: LABEL_BOX_PX.h, top: `${LABEL_TOP * 100}%` }} className="absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1 text-center font-mono font-bold uppercase text-card-green-text">
                {label.kind === "lobby" ? (
                  <>
                    {label.roomCode !== null && <span data-label-room className="whitespace-nowrap text-2xl leading-none tracking-widest">{label.roomCode}</span>}
                    {label.waiting && <span data-label-waiting className="text-[10px] leading-3">{t("lobby.waiting")}</span>}
                  </>
                ) : (
                  <>
                    <span data-label-title className="text-[10px] leading-3">{t("table.writing")}</span>
                    <span data-label-count className="whitespace-nowrap text-[10px] leading-3 tracking-[-.09em]">{t("table.writingDone", { done: label.done, total: label.total })}</span>
                  </>
                )}
              </div>
            )}
            {/* The green card, small and decorative: the screen's one-line green copy (`GreenCard`, #205) is the accessible one.
                #226: the result branch owns the green pairing, so the standalone felt green hides while the result frame is drawn. */}
            {resultDoc === null && (
              <div data-area="green" style={{ width: greenArea.w, height: greenArea.h, top: `${GREEN_TOP[density] * 100}%`, left: "50%" }} className="absolute -translate-x-1/2 -translate-y-1/2">
                {model.green !== null && (
                  <div data-felt-green aria-hidden="true" style={{ borderRadius: `${top}px ${top}px ${bottom}px ${bottom}px` }} className={`flex h-full w-full items-center justify-center border-[3px] border-card-edge bg-card-green ${density === "full" ? "p-0.5" : "p-2"} text-center leading-tight text-card-green-text`}>
                    <span style={{ fontSize: feltGreenFontPx(model.green.text, density), hyphens: feltGreenHyphens(model.green.text, density), letterSpacing: "-.04em" }} className="[overflow-wrap:anywhere]">{feltGreenText(model.green.text, density)}</span>
                  </div>
                )}
              </div>
            )}
            {/* #231: the decorative face-down deck beside the standalone green card; no deck in lobby/writing, hidden with the result frame. */}
            {resultDoc === null && model.green !== null && (
              <div data-area="deck" aria-hidden="true" style={{ width: DECK_BOX_PX.w, height: DECK_BOX_PX.h, top: `calc(${GREEN_TOP[density] * 100}% + ${DECK_SHIFT_PX[density]}px)`, left: `calc(50% + ${deckLeft}px)` }} className="absolute -translate-x-1/2 -translate-y-1/2">
                {Array.from({ length: DECK_BACKS }, (_, i) => (
                  <span key={i} className="absolute rounded-md border border-card-red-text bg-card-red" style={{ width: DECK_CARD_PX.w, height: DECK_CARD_PX.h, left: i * DECK_STEP_PX, top: (DECK_BACKS - 1 - i) * DECK_STEP_PX }} />
                ))}
              </div>
            )}
            <div data-area="pool" style={{ top: `${(resultDoc !== null ? RESULT_TOP[density] : POOL_TOP[density]) * 100}%`, width: resultDoc !== null ? "100%" : `${POOL_WIDTH[density] * 100}%`, left: "50%" }} className="absolute -translate-x-1/2 -translate-y-1/2">
              <Pool cards={model.pool.faceUp} faceDown={model.pool.faceDown} density={density} resultDoc={resultDoc} names={model.names} />
            </div>
          </div>
        )}
        <div data-screen-wrap className={model === null ? "contents" : playsFirst ? "col-start-1 row-start-3 flex flex-col" : "col-start-1 row-start-4 flex flex-col landscape:row-start-3"}>{children}</div>
        {model !== null && model.layers.includes("spectator") && (
          <p data-banner="spectating" className="col-start-1 row-start-2 px-4 text-center landscape:col-span-2 text-sm font-medium">{t("table.spectating")}</p>
        )}
        {model !== null && !over && (
          <ol aria-label={t("table.players")} data-seat-list className={box}>
            {model.seats.map((seat) => (
              <Seat
                key={seat.id}
                seat={seat}
                base={model.base}
                at={layout[seat.slot]!}
                density={density}
                dimmed={paused}
                avatar={avatarStates?.get(seat.id)}
                result={resultDoc === null ? undefined : seat.id === winnerId ? "winner" : seat.id === judgeId ? "judged" : undefined}
              />
            ))}
          </ol>
        )}
        {model !== null && !over && density === "compact" && <Suspense fallback={null}><TalkBubbles seats={model.seats} layout={layout} n={model.n} viewerSlot={model.viewerSlot} box={box} dimmed={paused} /></Suspense>}
        {model !== null && <div ref={layer} data-motion-layer aria-hidden="true" className="pointer-events-none fixed inset-0 z-20 overflow-hidden" />}
        {model !== null && (["pause", "departure"] as const).map((name) => (
          <div key={name} data-layer={name} data-active={model.layers.includes(name)} hidden />
        ))}
      </div>
    </TableContext>
  );
}
