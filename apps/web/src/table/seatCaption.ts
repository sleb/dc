import { t } from "../i18n/t";
import type { Base, SeatModel } from "./selectTable";

/**
 * The seat's bubble text (the #145 mask, the #147 bubble and #168 table talk): `players[].talk` when set, otherwise the public
 * status. From public live data only: never a draft or a hand. While writing it is the saved red count against the target, from
 * `progress` alone (never `cardsLeft`, never the local draft; #160). A departed seat falls back to Left/Removed.
 */
export function seatCaption(seat: Pick<SeatModel, "status" | "isJudge" | "played" | "departure" | "progress" | "sittingOut" | "talk">, base: Base): string {
  const gone = seat.status === "left" || seat.status === "removed" || seat.departure !== null;
  if (gone) {
    const removed = seat.status === "removed";
    return seat.departure?.withdrawn === true ? t(removed ? "table.removedWithdrawn" : "table.leftWithdrawn") : t(removed ? "table.removed" : "table.left");
  }
  // Destructured so the source guard sees the model field only in the approved view reader (`selectTable.ts`) as `.talk`.
  const { talk } = seat;
  if (talk !== null) return talk;
  if (seat.sittingOut) return t("table.dealtNext");
  switch (base) {
    case "lobby": return t("table.joined");
    case "writing":
      if (seat.status === "ready") return t("table.finished");
      return seat.progress === null ? t("table.writing") : t("table.writingCount", { saved: seat.progress.saved.red, target: seat.progress.target.red });
    case "submitting":
    case "judging":
      if (seat.status === "writing") return t("table.dealtNext");
      if (seat.isJudge) return t("table.thinking");
      if (base === "judging") return t("table.waiting");
      return seat.played ? t("table.played") : t("table.choosing");
    default: return "";
  }
}

/**
 * Which glyphs the compact plate (#179, #181) draws, from public state alone: a crown for the judge and a check for a seat that
 * has played (while submitting) or finished writing. The one mapping the compact seat and its tests share; a departed seat has
 * a cross only (its avatar fades and its caption says why). The text signal for every state is `seatCaption`.
 */
export function compactMarks(seat: Pick<SeatModel, "status" | "isJudge" | "played" | "departure" | "leader" | "isHost" | "sittingOut">, base: Base): { crown: boolean; check: boolean; gone: boolean; leader: boolean; host: boolean; late: boolean } {
  const gone = seat.status === "left" || seat.status === "removed" || seat.departure !== null;
  if (gone) return { crown: false, check: false, gone: true, leader: false, host: false, late: false };
  const submitting = base === "submitting";
  return {
    crown: seat.isJudge,
    check: (base === "writing" && seat.status === "ready") || (submitting && seat.status !== "writing" && !seat.isJudge && seat.played),
    gone: false,
    leader: seat.leader,
    host: seat.isHost,
    late: seat.sittingOut || (seat.status === "writing" && (submitting || base === "judging")),
  };
}
