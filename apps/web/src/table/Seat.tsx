import type { CSSProperties } from "react";
import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import { seatCaption } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { seatHeightCss, seatWidthCss, type Point } from "./slots";

const BADGE = "rounded border border-muted px-0.5 text-[10px] leading-3";

/**
 * One seat: avatar, name, score, public status and the judge, leader and host markers, all as text so colour and motion are never the
 * only signal. A departed seat fades its avatar only, so its text keeps full contrast. It is placed by the four custom properties that `index.css` picks
 * between by orientation.
 */
export function Seat({ seat, base, landscape, portrait }: { seat: SeatModel; base: Base; landscape: Point; portrait: Point }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const style = {
    "--pw": seatWidthCss("portrait"), "--ph": seatHeightCss("portrait"), "--lw": seatWidthCss("landscape"), "--lh": seatHeightCss("landscape"),
    "--lx": `${landscape.x}%`, "--ly": `${landscape.y}%`, "--px": `${portrait.x}%`, "--py": `${portrait.y}%`,
  } as CSSProperties;
  const caption = seatCaption(seat, base);
  return (
    <li
      data-seat
      data-slot={seat.slot}
      {...(seat.isViewer && { "data-viewer": "" })}
      {...(gone && { "data-departed": "" })}
      style={style}
      className={`absolute grid -translate-x-1/2 -translate-y-1/2 grid-cols-[24px_1fr] content-start gap-x-0.5 gap-y-px overflow-hidden rounded-lg border bg-seat p-0.5 text-xs text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : "border-muted"}`}
    >
      <span className={`row-start-1 landscape:row-span-4 ${gone ? "opacity-60 grayscale" : ""}`}><Avatar id={seat.id} size={24} /></span>
      <span data-badges className="flex min-h-[38px] flex-col items-start gap-px landscape:min-h-0 landscape:flex-row landscape:flex-wrap landscape:gap-0.5">
        {seat.isJudge && <span data-badge="judge" className={BADGE}>{t("table.judge")}</span>}
        {seat.leader && <span data-badge="leader" className={BADGE}>{t("standings.leader")}</span>}
        {seat.isHost && <span data-badge="host" className={BADGE}>{t("table.host")}</span>}
      </span>
      <span data-seat-name className="col-span-2 truncate font-medium landscape:col-span-1">
        {seat.name}
        {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
      </span>
      <span data-score className="col-span-2 landscape:col-span-1">{t("table.points", { n: seat.score })}</span>
      <span data-caption className="col-span-2 line-clamp-3 text-[11px] leading-[13px] text-muted landscape:col-span-1 landscape:line-clamp-2">{caption}</span>
    </li>
  );
}
