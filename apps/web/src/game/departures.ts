// The leave notices of the current round (#126, LLD 7 sections 7.1 and 9.2): every player whose `departure` names the open
// round, in `players[]` order, with the line that says who left and whether their card was withdrawn. The line names the
// player only: never card text or ids (section 7.4). A departure from another round, or from before play (round null),
// says nothing. A void keeps the round number, so the notice survives it.
import type { GameViewLoose } from "@dc/contracts";
import { t } from "../i18n/t";

export type DepartureLine = { id: string; line: string };

export function departureLines(view: GameViewLoose | null): DepartureLine[] {
  if (view === null || view.kind !== "live" || view.round === null) return [];
  const round = view.round.number;
  return view.players.flatMap((p) => {
    const d = p.departure;
    if (d === null || d === undefined || d.round !== round) return [];
    const removed = p.status === "removed";
    const key = removed ? (d.withdrawn ? "round.departed.removedWithdrawn" : "round.departed.removed") : d.withdrawn ? "round.departed.leftWithdrawn" : "round.departed.left";
    return [{ id: p.id, line: t(key, { name: p.name }) }];
  });
}
