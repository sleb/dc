// The one polite live region's content (LLD 7 section 9.2): a remote transition into a waited-on state says it is your
// turn plus the screen's line once, a new resolved round says the result once, and a player who leaves the open round or
// newly sets table talk is named once, for every live audience (#126, #168). Own actions, plain snapshots and the first
// view are silent; the region never repeats per snapshot.
import type { GameViewLoose } from "@dc/contracts";
import { t } from "../i18n/t";
import { departureLines } from "./departures";
import { screenFor } from "./screenFor";
import type { ChangeCause } from "./viewReducer";

const LINE = { write: "announce.write", hand: "announce.pick", judgeReveal: "announce.judge" } as const;

const waitedOn = (view: GameViewLoose | null): boolean =>
  view !== null && view.kind === "live" && view.audience === "player" && view.waitingOn.includes(view.you.playerId);

export function announcement(previous: GameViewLoose | null, next: GameViewLoose | null, cause: ChangeCause): string | null {
  if (cause !== "remote" || next === null) return null;
  const lines: string[] = [];
  if (previous !== null) {
    const told = new Set(departureLines(previous).map((d) => d.id));
    for (const d of departureLines(next)) if (!told.has(d.id)) lines.push(d.line);
  }
  if (waitedOn(next) && !waitedOn(previous)) {
    const key = screenFor(next);
    const line = key in LINE ? t(LINE[key as keyof typeof LINE]) : null;
    lines.push(line === null ? t("announce.turn") : `${t("announce.turn")} ${line}`);
  }
  const before = previous?.kind === "live" ? previous.resolved : 0;
  if (next.kind === "live" && next.audience === "player" && next.resolved > before) lines.push(t("announce.result", { round: next.resolved }));
  // #168: remote newly set non-null talk for any seat, once in players[] order, appended after leave, turn and result.
  if (previous !== null && previous.kind === "live" && next.kind === "live") {
    for (const p of next.players) {
      const was = previous.players.find((q) => q.id === p.id)?.talk ?? null;
      if (was === null && p.talk !== null) lines.push(t("announce.talk", { name: p.name, emote: p.talk }));
    }
  }
  return lines.length === 0 ? null : lines.join(" ");
}
