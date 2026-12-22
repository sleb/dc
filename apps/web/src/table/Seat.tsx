import { t } from "../i18n/t";
import { Avatar } from "./Avatar";
import type { AvatarState } from "./avatarState";
import { compactMarks, seatCaption } from "./seatCaption";
import type { Base, SeatModel } from "./selectTable";
import { SEAT_TILE_PX, seatHeightCss, seatWidthCss, type Density, type Point } from "./slots";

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
const NameLine = ({ seat, nameClass, scoreClass }: { seat: SeatModel; nameClass: string; scoreClass: string }) => (
  <>
    <span data-seat-name className={nameClass}>
      {seat.name}
      {seat.isViewer && <span className="sr-only"> {t("table.you")}</span>}
    </span>
    <span data-score className={scoreClass}>{t("table.points", { n: seat.score })}</span>
  </>
);
/** The compact glyphs: the crown, cross and check on the tile's corner, and (`true`) the leader, host and late-joiner chips in the bottom marker row (#219). */
const GLYPHS = [["crown", "\u265B", false], ["gone", "\u2715", false], ["check", "\u2713", false], ["leader", "\u2605", true], ["host", "\u2302", true], ["late", "+", true]] as const;
const FADE = "opacity-60 grayscale";

/** One seat at the density `slots.ts` chose for the table (`densityFor`): the full seat for N 1 to 5, the compact plate above. */
export function Seat({ density = "full", ...props }: { seat: SeatModel; base: Base; at: Point; density?: Density; dimmed?: boolean; avatar?: AvatarState | undefined; result?: "winner" | "judged" | null }) {
  return density === "compact" ? <CompactSeat {...props} /> : <FullSeat {...props} />;
}

/**
 * The full seat (#196): a transparent 80 by 120 outer box placed by `at`, holding a centred stack of the 40 px framed avatar
 * tile (the viewer or judge spotlight ring is the avatar tile's own border, #222; a played or finished seat draws its own
 * `data-outline` layer, #230), the name and score plate (tinted for the viewer, #230), the 2-line caption bubble (28 px
 * alone, 36 px with the writing meter) and the visible judge, leader and host chips. Each text block paints its own
 * `bg-seat` surface over the felt. A departed seat fades its avatar only, so its text keeps full contrast.
 */
function FullSeat({ seat, base, at, dimmed = false, avatar, result = null }: { seat: SeatModel; base: Base; at: Point; dimmed?: boolean; avatar?: AvatarState | undefined; result?: "winner" | "judged" | null }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const winner = !gone && result === "winner";
  const judged = !gone && result === "judged";
  const caption = seatCaption(seat, base);
  const { talk } = seat;
  const talking = !gone && talk !== null;
  const marks = compactMarks(seat, base);
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  // A departed seat owns its committed grey (`opacity-60 grayscale`); a pause never stacks a second opacity on it.
  const dim = dimmed && !gone;
  // The judge spotlight (#164, #222): the seat named by `round.judgeId` while a round is open; the avatar border is the judge ring (the viewer's avatar border keeps the viewer ring).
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
      {...(winner && { "data-seat-result": "winner" })}
      {...(judged && { "data-seat-result": "judged" })}
      style={{ width: seatWidthCss("full"), height: seatHeightCss("full"), left: `${at.x}%`, top: `${at.y}%` }}
      className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-px text-fg"
    >
      <span data-seat-tile className={winner ? "relative shrink-0 rounded-md -translate-y-1 bg-result-gold p-0.5 shadow-[0_4px_0_var(--color-tile-frame)]" : "relative shrink-0 rounded-md"}>
        {winner && <span data-seat-bubble="plus" aria-hidden="true" className="absolute bottom-full left-1/2 mb-0.5 flex -translate-x-1/2 items-center justify-center whitespace-nowrap rounded-sm bg-card-green px-1 font-mono text-[10px] font-bold leading-none text-card-green-text outline outline-2 outline-fg shadow-[0_2px_0_var(--color-tile-frame)]">{"+1"}</span>}
        {judged && <span data-seat-bubble="judged" aria-hidden="true" className="absolute bottom-full left-1/2 mb-0.5 flex -translate-x-1/2 items-center justify-center whitespace-nowrap rounded-sm bg-seat px-1 font-mono text-[10px] font-bold leading-none text-fg outline outline-2 outline-fg shadow-[0_2px_0_var(--color-tile-frame)]">{"judged"}</span>}
        <span data-avatar-fade className={`flex ${gone ? FADE : ""}${dim ? " opacity-50" : ""}`}><Avatar id={seat.id} size={SEAT_TILE_PX.full} state={avatar} ring={seat.isViewer ? "viewer" : spotlight ? "judge" : null} /></span>
        {marks.check && <span data-outline aria-hidden="true" className={`pointer-events-none absolute inset-0 rounded-md ring-2 ring-v ${dim ? "opacity-50" : ""}`} />}
      </span>
      <span className={`flex w-full items-center justify-between px-1 text-[10px] ${seat.isViewer ? "bg-seat-you text-fg" : "bg-seat"}`} style={{ height: 16 }}>
        <NameLine seat={seat} nameClass="truncate font-medium" scoreClass={`shrink-0 ${seat.isViewer ? "text-fg" : "text-muted"}`} />
      </span>
      <div className="flex w-full flex-col" style={{ height: meter !== null ? 36 : 28, gap: 2 }}>
        <span data-caption {...(talking && { "data-talk": "" })} className="line-clamp-2 h-7 w-full bg-seat py-0.5 text-[10px] leading-3 text-muted">
          {marks.check && <span aria-hidden="true">{"\u2713 "}</span>}
          {caption}
        </span>
        {meter !== null && <Meter name={seat.name} meter={meter} h={6} />}
      </div>
      <span data-badges className="flex w-full flex-wrap items-start justify-center gap-px overflow-hidden" style={{ height: 25 }}>
        <Badges seat={seat} className="bg-seat px-1 text-[10px] leading-3 text-muted" />
      </span>
    </li>
  );
}

/**
 * The compact plate (#179, 56 by 64 px): a glyph tile, the name and the score pill. The text signal for every state is neither colour
 * nor motion: a crown (judge) or check (played, finished) glyph where there is one, a leader, host or late-joiner chip, the badges and the caption as screen-reader text,
 * and a `title` that says it all (a talking plate's visible bubble is the table's `TalkBubbles` layer, #203). The leader, host and late-joiner chips straddle the plate's bottom edge in `MARKER_ZONE.bottom` (#219), so the box does not clip. A played or finished seat is also outlined in `ring-v` on its own `data-outline` layer, the viewer's avatar border carries the viewer ring and its name/score rows are tinted, a departed seat fades its avatar and shows a cross.
 */
function CompactSeat({ seat, base, at, dimmed = false, avatar, result = null }: { seat: SeatModel; base: Base; at: Point; dimmed?: boolean; avatar?: AvatarState | undefined; result?: "winner" | "judged" | null }) {
  const gone = seat.departure !== null || seat.status === "left" || seat.status === "removed";
  const winner = !gone && result === "winner";
  const judged = !gone && result === "judged";
  const caption = seatCaption(seat, base);
  const { talk } = seat;
  const talking = !gone && talk !== null;
  const marks = compactMarks(seat, base);
  const meter = !gone && base === "writing" && seat.status === "writing" ? seat.progress : null;
  // A departed plate keeps its committed grey; the pause dims only its avatar and played outline (never its text).
  const dim = dimmed && !gone;
  const title = [seat.name + (seat.isViewer ? ` ${t("table.you")}` : ""), ...badgesOf(seat).map((b) => b[1]), caption].filter((part) => part !== "").join(", ");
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
      {...(winner && { "data-seat-result": "winner" })}
      {...(judged && { "data-seat-result": "judged" })}
      title={title}
      style={{ width: seatWidthCss("compact"), height: seatHeightCss("compact"), left: `${at.x}%`, top: `${at.y}%` }}
      className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-lg border border-muted bg-seat p-px text-[10px] leading-3 text-fg"
    >
      <span data-seat-tile className={winner ? "relative shrink-0 rounded-md -translate-y-1 bg-result-gold p-0.5 shadow-[0_4px_0_var(--color-tile-frame)]" : "relative shrink-0 rounded-md"}>
        {winner && <span data-seat-bubble="plus" aria-hidden="true" className="absolute bottom-full left-1/2 mb-0.5 flex -translate-x-1/2 items-center justify-center whitespace-nowrap rounded-sm bg-card-green px-1 font-mono text-[9px] font-bold leading-none text-card-green-text outline outline-2 outline-fg shadow-[0_2px_0_var(--color-tile-frame)]">{"+1"}</span>}
        {judged && <span data-seat-bubble="judged" aria-hidden="true" className="absolute bottom-full left-1/2 mb-0.5 flex -translate-x-1/2 items-center justify-center whitespace-nowrap rounded-sm bg-seat px-1 font-mono text-[9px] font-bold leading-none text-fg outline outline-2 outline-fg shadow-[0_2px_0_var(--color-tile-frame)]">{"judged"}</span>}
        <span data-avatar-fade className={`block ${gone ? FADE : ""}${dim ? " opacity-50" : ""}`}><Avatar id={seat.id} size={SEAT_TILE_PX.compact} state={avatar} ring={seat.isViewer ? "viewer" : spotlight ? "judge" : null} /></span>
        {marks.check && <span data-outline aria-hidden="true" className={`pointer-events-none absolute inset-0 rounded-md ring-2 ring-v ${dim ? "opacity-50" : ""}`} />}
        {GLYPHS.map(([kind, char, chip]) => !chip && marks[kind] && <span key={kind} data-glyph={kind} aria-hidden="true" className={glyph}>{char}</span>)}
      </span>
      <NameLine seat={seat} nameClass={`w-full truncate text-center font-medium ${seat.isViewer ? "bg-seat-you text-fg" : ""}`} scoreClass={`w-full truncate text-center ${seat.isViewer ? "bg-seat-you text-fg" : ""}`} />
      <span data-badges><Badges seat={seat} className="sr-only" /></span>
      <span data-caption {...(talking && { "data-talk": "" })} className="sr-only">{caption}</span>
      {/* Drawn over the tile's foot (the 4 px meter slot under the score is the chip row's); last in the DOM, as before. */}
      {meter !== null && <span className="absolute inset-x-px rounded-full bg-seat" style={{ top: 29 }}><Meter name={seat.name} meter={meter} h={4} /></span>}
      {(marks.leader || marks.host || marks.late) && (
        <span data-marks className="absolute left-1/2 flex -translate-x-1/2" style={{ bottom: -5, columnGap: 2 }}>
          {GLYPHS.map(([kind, char, chip]) => chip && marks[kind] && <span key={kind} data-glyph={kind} aria-hidden="true" className="flex items-center justify-center rounded-sm bg-fg text-[9px] font-bold leading-none text-bg" style={{ width: 12, height: 10 }}>{char}</span>)}
        </span>
      )}
    </li>
  );
}
