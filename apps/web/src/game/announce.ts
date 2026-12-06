// The one polite live region's content (LLD 7 section 9.2): a remote transition into a waited-on state says it is your
// turn plus the screen's line once, and a new resolved round says the result once. Own actions and plain snapshots are
// silent; the region never repeats per snapshot.
import type { GameViewLoose } from "@dc/contracts";
import { t } from "../i18n/t";
import { screenFor } from "./screenFor";
import type { ChangeCause } from "./viewReducer";

const LINE = { write: "announce.write", hand: "announce.pick", judgeReveal: "announce.judge" } as const;

const waitedOn = (view: GameViewLoose | null): boolean =>
  view !== null && view.kind === "live" && view.audience === "player" && view.waitingOn.includes(view.you.playerId);

export function announcement(previous: GameViewLoose | null, next: GameViewLoose | null, cause: ChangeCause): string | null {
  if (cause !== "remote" || next === null) return null;
  const lines: string[] = [];
  if (waitedOn(next) && !waitedOn(previous)) {
    const key = screenFor(next);
    const line = key in LINE ? t(LINE[key as keyof typeof LINE]) : null;
    lines.push(line === null ? t("announce.turn") : `${t("announce.turn")} ${line}`);
  }
  const before = previous?.kind === "live" ? previous.resolved : 0;
  if (next.kind === "live" && next.audience === "player" && next.resolved > before) lines.push(t("announce.result", { round: next.resolved }));
  return lines.length === 0 ? null : lines.join(" ");
}
