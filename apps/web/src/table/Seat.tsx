import type { CSSProperties } from "react";
import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import { compactMarks, seatCaption } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { METER_PX, SEAT_COMPACT_LINES_PX, SEAT_LINES_PX, seatHeightCss, seatWidthCss, type Density, type Point } from "./slots";

const BADGE = "rounded border border-muted px-0.5 text-[10px] leading-3";

/** One seat at the density `slots.ts` chose for the table (`densityFor`): the full seat for N 1 to 5, the compact plate above. */
export function Seat({ density = "full", ...props }: { seat: SeatModel; base: Base; at: Point; density?: Density }) {
  return density === "compact" ? <CompactSeat {...props} /> : <FullSeat {...props} />;
}

/**
 * The full seat: avatar, name, score, public status and the judge, leader and host markers, all as text so colour and motion are never the
 * only signal. A departed seat fades its avatar only, so its text keeps full contrast. It is placed by `at`, a percentage of the table box.
 */
function FullSeat({ seat, base, at }: { seat: SeatModel; base: Base; at: Point }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const style = {
    width: seatWidthCss("full"), height: seatHeightCss("full"),
    left: `${at.x}%`, top: `${at.y}%`,
  } as CSSProperties;
  const caption = seatCaption(seat, base);
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  // A face-down card in the pool (#161): only while submitting, from the public `submittedBy` alone; judging shows none, so a card never says whose it is.
  const facedown = !gone && base === "submitting" && seat.played;
  const finished = !gone && base === "writing" && seat.status === "ready";
  return (
    <li
      data-seat
      data-density="full"
      data-seat-id={seat.id}
      data-slot={seat.slot}
      {...(seat.isViewer && { "data-viewer": "" })}
      {...(gone && { "data-departed": "" })}
      style={style}
      className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col gap-px overflow-hidden rounded-lg border bg-seat p-0.5 text-xs text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : "border-muted"}`}
    >
      <div className="flex items-start gap-0.5" style={{ height: SEAT_LINES_PX.badges }}>
        <span className="flex shrink-0 flex-col items-center gap-px">
          <span className={gone ? "opacity-60 grayscale" : ""}><Avatar id={seat.id} size={24} /></span>
          {/* In the badge row's flow under the 24 px avatar: 24 + 1 + 12 = 37 px of the 38 px row, so it cannot reach the name line. */}
          {facedown && <span data-facedown aria-hidden="true" className="h-3 w-2 shrink-0 rounded-[2px] border border-card-red-text bg-card-red" />}
        </span>
        <span data-badges className="flex flex-col items-start gap-px">
          {seat.isJudge && <span data-badge="judge" className={BADGE}>{t("table.judge")}</span>}
          {seat.leader && <span data-badge="leader" className={BADGE}>{t("standings.leader")}</span>}
          {seat.isHost && <span data-badge="host" className={BADGE}>{t("table.host")}</span>}
        </span>
      </div>
      <span data-seat-name className="truncate font-medium">
        {seat.name}
        {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
      </span>
      <span data-score>{t("table.points", { n: seat.score })}</span>
      <div className="flex flex-col overflow-hidden" style={{ height: SEAT_LINES_PX.caption, gap: METER_PX.gap }}>
        <span data-caption className={`${meter === null ? "line-clamp-3" : "line-clamp-2"} text-[11px] leading-[13px] text-muted`}>
          {finished && <span aria-hidden="true">{"\u2713 "}</span>}
          {caption}
        </span>
        {meter !== null && (
          <div
            role="meter"
            aria-label={t("table.meterName", { name: seat.name })}
            aria-valuemin={0}
            aria-valuemax={meter.target.red}
            aria-valuenow={Math.min(meter.saved.red, meter.target.red)}
            style={{ height: METER_PX.h }}
            className="shrink-0 overflow-hidden rounded-full border border-muted"
          >
            <div data-meter-fill className="h-full bg-muted" style={{ width: `${meter.target.red === 0 ? 0 : Math.min(100, (100 * meter.saved.red) / meter.target.red)}%` }} />
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The compact plate (#179, 56 by 64 px): a glyph tile, the name and the score pill. The text signal for every state is neither colour
 * nor motion: a crown (judge) or check (played, finished) glyph where there is one, the badges and the caption as screen-reader text,
 * and a `title` that says it all. A played seat is also outlined, the viewer is ringed, a departed seat fades its avatar and shows a cross.
 */
function CompactSeat({ seat, base, at }: { seat: SeatModel; base: Base; at: Point }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const caption = seatCaption(seat, base);
  const marks = compactMarks(seat, base);
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  const badges = [
    seat.isJudge && ["judge", t("table.judge")],
    seat.leader && ["leader", t("standings.leader")],
    seat.isHost && ["host", t("table.host")],
  ].filter((b): b is [string, string] => b !== false);
  const title = [seat.name + (seat.isViewer ? ` ${t("table.you")}` : ""), ...badges.map(([, text]) => text), caption].filter((part) => part !== "").join(", ");
  const style = { width: seatWidthCss("compact"), height: seatHeightCss("compact"), left: `${at.x}%`, top: `${at.y}%` } as CSSProperties;
  const glyph = "absolute -right-2 top-0 flex h-3 w-3 items-center justify-center rounded-full border border-muted bg-seat text-[10px] leading-none text-fg";
  return (
    <li
      data-seat
      data-density="compact"
      data-seat-id={seat.id}
      data-slot={seat.slot}
      {...(seat.isViewer && { "data-viewer": "" })}
      {...(gone && { "data-departed": "" })}
      title={title}
      style={style}
      className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center overflow-hidden rounded-lg border bg-seat p-px text-[10px] leading-3 text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : "border-muted"}`}
    >
      <span data-seat-tile className={`relative shrink-0 rounded-md ${marks.check ? "ring-2 ring-fg" : ""}`}>
        <span data-avatar-fade className={`block ${gone ? "opacity-60 grayscale" : ""}`}><Avatar id={seat.id} size={SEAT_COMPACT_LINES_PX.tile} /></span>
        {marks.crown && <span data-glyph="crown" aria-hidden="true" className={glyph}>{"\u265B"}</span>}
        {marks.gone && <span data-glyph="gone" aria-hidden="true" className={glyph}>{"\u2715"}</span>}
        {marks.check && <span data-glyph="check" aria-hidden="true" className={glyph}>{"\u2713"}</span>}
        {marks.facedown && <span data-facedown aria-hidden="true" className="absolute -left-2 bottom-0 h-3 w-2 rounded-[2px] border border-card-red-text bg-card-red" />}
      </span>
      <span data-seat-name className="w-full truncate text-center font-medium">
        {seat.name}
        {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
      </span>
      <span data-score className="w-full truncate text-center">{t("table.points", { n: seat.score })}</span>
      <span data-badges>
        {badges.map(([kind, text]) => <span key={kind} data-badge={kind} className="sr-only">{text}</span>)}
      </span>
      <span data-caption className="sr-only">{caption}</span>
      {meter !== null && (
        <div
          role="meter"
          aria-label={t("table.meterName", { name: seat.name })}
          aria-valuemin={0}
          aria-valuemax={meter.target.red}
          aria-valuenow={Math.min(meter.saved.red, meter.target.red)}
          style={{ height: SEAT_COMPACT_LINES_PX.meter }}
          className="w-full shrink-0 overflow-hidden rounded-full border border-muted"
        >
          <div data-meter-fill className="h-full bg-muted" style={{ width: `${meter.target.red === 0 ? 0 : Math.min(100, (100 * meter.saved.red) / meter.target.red)}%` }} />
        </div>
      )}
    </li>
  );
}
