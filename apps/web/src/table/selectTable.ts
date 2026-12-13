// The only place under table/ that reads the view (LLD 7 section 7.1a). It names exactly the #144 whitelist and the named
// additions: phase, paused, audience, target, resolved, round.number / phase / judgeId / submittedBy, and per player id,
// name, score, status, joinOrder, isHost, departure, progress, plus the viewer's own id. Nothing private is read, so
// nothing private can reach a seat (the source guard in guard.test.ts enforces it).
import type { GameViewLoose } from "@dc/contracts";
import { isLeader, topScore } from "../game/leaders";
import { assignSlots, viewerSlotOf } from "./slots";

export type Base = "lobby" | "writing" | "submitting" | "judging" | "over";
export type Layer = "pause" | "departure" | "spectator";
export type Departure = { round: number | null; withdrawn: boolean };
export type Progress = { saved: { red: number; green: number }; target: { red: number; green: number } };

export type SeatModel = {
  id: string;
  name: string;
  score: number;
  status: string;
  joinOrder: number;
  isHost: boolean;
  isJudge: boolean;
  isViewer: boolean;
  departure: Departure | null;
  /** The saved and target counts: drawn as the writing caption and meter (#160); never a draft. */
  progress: Progress | null;
  slot: number;
  /** Holds the top score (never at 0), from `players[].score` alone (#159). */
  leader: boolean;
  /** In `round.submittedBy`: a face-down card is in the pool. */
  played: boolean;
};

export type TableModel = {
  base: Base;
  layers: Layer[];
  seats: SeatModel[];
  viewerSlot: number;
  n: number;
  judgeId: string | null;
  target: number;
  resolved: number;
  round: { number: number; phase: string } | null;
  /** The round's green card, public to everyone: drawn small on the felt (#163). */
  green: { id: string; text: string } | null;
};

const baseOf = (phase: string, roundPhase: string | undefined): Base =>
  phase === "WRITING" ? "writing"
  : phase === "PLAYING" ? (roundPhase === "JUDGING" ? "judging" : "submitting")
  : phase === "FINISHED" || phase === "ENDED" ? "over"
  : "lobby";

/** The table for a live view; null for a departed viewer, who sees the Departed screen instead. */
export function selectTable(view: GameViewLoose): TableModel | null {
  if (view.kind !== "live") return null;
  const { slotOf, displaced, n } = assignSlots(view.players);
  const viewerId = view.audience === "player" ? view.you.playerId : null;
  const judgeId = view.round?.judgeId ?? null;
  const played = new Set(view.round?.submittedBy ?? []);
  const top = topScore(view.players);
  const seats = view.players
    .filter((p) => !displaced.has(p.id) && slotOf.has(p.id))
    .map((p): SeatModel => ({
      id: p.id, name: p.name, score: p.score, status: p.status, joinOrder: p.joinOrder, isHost: p.isHost,
      isJudge: p.id === judgeId, isViewer: p.id === viewerId, departure: p.departure, progress: p.progress,
      slot: slotOf.get(p.id)!, leader: isLeader(p, top), played: played.has(p.id),
    }))
    .sort((a, b) => a.slot - b.slot);
  const spectating = view.audience === "spectator" || (view.audience === "host" && view.phase !== "LOBBY");
  const layers: Layer[] = [
    ...(view.paused ? (["pause"] as const) : []),
    ...(seats.some((s) => s.departure !== null) ? (["departure"] as const) : []),
    ...(spectating ? (["spectator"] as const) : []),
  ];
  return {
    base: baseOf(view.phase, view.round?.phase), layers, seats, viewerSlot: viewerSlotOf(view), n, judgeId,
    target: view.target, resolved: view.resolved,
    round: view.round === null ? null : { number: view.round.number, phase: view.round.phase },
    green: view.round?.green ?? null,
  };
}
