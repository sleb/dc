import { t } from "../i18n/t";
import type { Base, SeatModel } from "./selectTable";

/**
 * The seat's public status text (the #145 mask and the #147 bubble fallback). From public status only: never a draft or a
 * hand. While writing it is the saved red count against the target, from `progress` alone (never `cardsLeft`, never the local
 * draft; #160). 6.10 and 6.11 let table talk replace this line.
 */
export function seatCaption(seat: Pick<SeatModel, "status" | "isJudge" | "played" | "departure" | "progress">, base: Base): string {
  const gone = seat.status === "left" || seat.status === "removed" || seat.departure !== null;
  if (gone) {
    const removed = seat.status === "removed";
    return seat.departure?.withdrawn === true ? t(removed ? "table.removedWithdrawn" : "table.leftWithdrawn") : t(removed ? "table.removed" : "table.left");
  }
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
