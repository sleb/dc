import type { CSSProperties } from "react";
import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import { compactMarks, seatCaption } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { METER_PX, SEAT_COMPACT_LINES_PX, SEAT_LINES_PX, seatHeightCss, seatWidthCss, type Density, type Point } from "./slots";

/** The writing meter (#160) on either density: the saved red count against the target, from `progress` alone. */
function Meter({ name, meter, h }: { name: string; meter: NonNullable<SeatModel["progress"]>; h: number }) {
  const { saved, target } = meter;
  return (
    <div role="meter" aria-label={t("table.meterName", { name })} aria-valuemin={0} aria-valuemax={target.red} aria-valuenow={Math.min(saved.red, target.red)} style={{ height: h }} className="w-full shrink-0 overflow-hidden rounded-full border border-muted">
      <div data-meter-fill className="h-full origin-left bg-muted" style={{ width: `${target.red === 0 ? 0 : Math.min(100, (100 * saved.red) / target.red)}%` }} />
    </div>
  );
}

const badgesOf = (seat: SeatModel): Array<[string, string]> => [
  ...(seat.isJudge ? [["judge", t("table.judge")] as [string, string]] : []),
  ...(seat.leader ? [["leader", t("standings.leader")] as [string, string]] : []),
  ...(seat.isHost ? [["host", t("table.host")] as [string, string]] : []),
];
const Badges = ({ seat, className }: { seat: SeatModel; className: string }) =>
  badgesOf(seat).map(([kind, text]) => <span key={kind} data-badge={kind} className={className}>{text}</span>);
const NameLine = ({ seat, className }: { seat: SeatModel; className: string }) => (
  <>
    <span data-seat-name className={className}>
      {seat.name}
      {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
    </span>
    <span data-score className={className.replace("font-medium", "")}>{t("table.points", { n: seat.score })}</span>
  </>
);
const FACEDOWN = "h-3 w-2 shrink-0 rounded-[2px] border border-card-red-text bg-card-red";
const GLYPHS = [["crown", "\u265B"], ["gone", "\u2715"], ["check", "\u2713"]] as const;
const FADE = "opacity-60 grayscale";

const BADGE = "rounded border border-muted px-0.5 text-[10px] leading-3";

/** One seat at the density `slots.ts` chose for the table (`densityFor`): the full seat for N 1 to 5, the compact plate above. */
export function Seat({ density = "full", ...props }: { seat: SeatModel; base: Base; at: Point; density?: Density; dimmed?: boolean; avatar?: AvatarState | undefined }) {
  return density === "compact" ? <CompactSeat {...props} /> : <FullSeat {...props} />;
}

/**
 * The full seat: avatar, name, score, public status and the judge, leader and host markers, all as text so colour and motion are never the
 * only signal. A departed seat fades its avatar only, so its text keeps full contrast. It is placed by `at`, a percentage of the table box.
 */
function FullSeat({ seat, base, at, dimmed = false, avatar }: { seat: SeatModel; base: Base; at: Point; dimmed?: boolean; avatar?: AvatarState | undefined }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const style = {
    width: seatWidthCss("full"), height: seatHeightCss("full"),
    left: `${at.x}%`, top: `${at.y}%`,
  } as CSSProperties;
  const caption = seatCaption(seat, base);
  const { talk } = seat;
  const talking = !gone && talk !== null;
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  // A departed seat owns its committed grey (`opacity-60 grayscale`); a pause never stacks a second opacity on it.
  const dim = dimmed && !gone;
  // A face-down card in the pool (#161): only while submitting, from the public `submittedBy` alone; judging shows none, so a card never says whose it is.
  const facedown = !gone && base === "submitting" && seat.played;
  const finished = !gone && base === "writing" && seat.status === "ready";
  // The judge spotlight (#164): the seat named by `round.judgeId` while a round is open; the ring is the fg token (the viewer keeps the focus ring).
  const spotlight = !gone && seat.isJudge && (base === "submitting" || base === "judging");
  return (
    <li
      data-seat
      data-density="full"
      data-seat-id={seat.id}
      data-slot={seat.slot}
      {...(seat.isViewer && { "data-viewer": "" })}
      {...(gone && { "data-departed": "" })}
      {...(spotlight && { "data-spotlight": "judge" })}
      style={style}
      className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col gap-px overflow-hidden rounded-lg border bg-seat p-0.5 text-xs text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : spotlight ? "border-fg ring-2 ring-fg" : "border-muted"}`}
    >
      <div className="flex items-start gap-0.5" style={{ height: SEAT_LINES_PX.badges }}>
        <span className="flex shrink-0 flex-col items-center gap-px">
          <span data-avatar-fade className={`${gone ? FADE : ""}${dim ? " opacity-50" : ""}`}><Avatar id={seat.id} size={24} state={avatar} /></span>
          {/* In the badge row's flow under the 24 px avatar: 24 + 1 + 12 = 37 px of the 38 px row, so it cannot reach the name line. */}
          {facedown && <span data-facedown aria-hidden="true" className={FACEDOWN} />}
        </span>
        <span data-badges className="flex flex-col items-start gap-px"><Badges seat={seat} className={BADGE} /></span>
      </div>
      <NameLine seat={seat} className="truncate font-medium" />
      <div className="flex flex-col overflow-hidden" style={{ height: SEAT_LINES_PX.caption, gap: METER_PX.gap }}>
        <span data-caption {...(talking && { "data-talk": "" })} className={`${meter === null ? "line-clamp-3" : "line-clamp-2"} text-[11px] leading-[13px] text-muted`}>
          {finished && <span aria-hidden="true">{"\u2713 "}</span>}
          {caption}
        </span>
        {meter !== null && <Meter name={seat.name} meter={meter} h={METER_PX.h} />}
      </div>
    </li>
  );
}

/**
 * The compact plate (#179, 56 by 64 px): a glyph tile, the name and the score pill. The text signal for every state is neither colour
 * nor motion: a crown (judge) or check (played, finished) glyph where there is one, the badges and the caption as screen-reader text,
 * and a `title` that says it all. A played seat is also outlined, the viewer is ringed, a departed seat fades its avatar and shows a cross.
 */
function CompactSeat({ seat, base, at, dimmed = false, avatar }: { seat: SeatModel; base: Base; at: Point; dimmed?: boolean; avatar?: AvatarState | undefined }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const caption = seatCaption(seat, base);
  const { talk } = seat;
  const talking = !gone && talk !== null;
  const marks = compactMarks(seat, base);
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  // A departed plate keeps its committed grey; the pause dims only its avatar and played outline (never its text).
  const dim = dimmed && !gone;
  const title = [seat.name + (seat.isViewer ? ` ${t("table.you")}` : ""), ...badgesOf(seat).map((b) => b[1]), caption].filter((part) => part !== "").join(", ");
  const style = { width: seatWidthCss("compact"), height: seatHeightCss("compact"), left: `${at.x}%`, top: `${at.y}%` } as CSSProperties;
  const glyph = "absolute -right-2 top-0 flex h-3 w-3 items-center justify-center rounded-full border border-muted bg-seat text-[10px] leading-none text-fg";
  const spotlight = !gone && seat.isJudge && (base === "submitting" || base === "judging");
  return (
    <li
      data-seat
      data-density="compact"
      data-seat-id={seat.id}
      data-slot={seat.slot}
      {...(seat.isViewer && { "data-viewer": "" })}
      {...(gone && { "data-departed": "" })}
      {...(spotlight && { "data-spotlight": "judge" })}
      title={title}
      style={style}
      className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center overflow-hidden rounded-lg border bg-seat p-px text-[10px] leading-3 text-fg ${seat.isViewer ? "border-focus ring-2 ring-focus" : spotlight ? "border-fg ring-2 ring-fg" : "border-muted"}`}
    >
      <span data-seat-tile className="relative shrink-0 rounded-md">
        <span data-avatar-fade className={`block ${gone ? FADE : ""}${dim ? " opacity-50" : ""}`}><Avatar id={seat.id} size={SEAT_COMPACT_LINES_PX.tile} state={avatar} /></span>
        {marks.check && <span data-outline aria-hidden="true" className={`pointer-events-none absolute inset-0 rounded-md ring-2 ring-fg${dim ? " opacity-50" : ""}`} />}
        {GLYPHS.map(([kind, char]) => marks[kind] && <span key={kind} data-glyph={kind} aria-hidden="true" className={glyph}>{char}</span>)}
        {marks.facedown && <span data-facedown aria-hidden="true" className={`absolute -left-2 bottom-0 ${FACEDOWN}`} />}
      </span>
      <NameLine seat={seat} className="w-full truncate text-center font-medium" />
      <span data-badges><Badges seat={seat} className="sr-only" /></span>
      <span data-caption {...(talking && { "data-talk": "" })} className="sr-only">{caption}</span>
      {meter !== null && <Meter name={seat.name} meter={meter} h={SEAT_COMPACT_LINES_PX.meter} />}
    </li>
  );
}
