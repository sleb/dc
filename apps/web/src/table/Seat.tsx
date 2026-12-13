import type { CSSProperties } from "react";
import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import { seatCaption } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { SEAT_FRACTION, SEAT_PX, type Point } from "./slots";

const rem = (px: number) => `${px / 16}rem`;
const BADGE = "rounded border border-muted px-1 text-[10px] leading-3";

/**
 * One seat: avatar, name, score, public status and the judge, leader and host markers, all as text so colour and motion are never the
 * only signal. A departed seat fades its avatar only, so its text keeps full contrast. It is placed by the four custom properties that `index.css` picks
 * between by orientation.
 */
export function Seat({ seat, base, landscape, portrait }: { seat: SeatModel; base: Base; landscape: Point; portrait: Point }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const style = {
    width: `min(${rem(SEAT_PX.w)}, ${SEAT_FRACTION * 100}%)`, height: rem(SEAT_PX.h),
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
      className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col gap-px overflow-hidden rounded-lg border bg-seat p-1 text-xs text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : "border-muted"}`}
    >
      <div className="flex h-7 items-start gap-1">
        <span className={gone ? "opacity-60 grayscale" : ""}><Avatar id={seat.id} /></span>
        <span className="flex flex-wrap gap-0.5">
          {seat.isJudge && <span data-badge="judge" className={BADGE}>{t("table.judge")}</span>}
          {seat.leader && <span data-badge="leader" className={BADGE}>{t("standings.leader")}</span>}
          {seat.isHost && <span data-badge="host" className={BADGE}>{t("table.host")}</span>}
        </span>
      </div>
      <span data-name className="truncate font-medium">
        {seat.name}
        {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
      </span>
      <span data-score>{t("table.points", { n: seat.score })}</span>
      <span data-caption className="truncate text-muted">{caption}</span>
    </li>
  );
}
