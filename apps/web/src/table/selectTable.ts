// The only place under table/ that reads the view (LLD 7 section 7.1a). It names exactly the #144 whitelist and the named
// additions: phase, paused, audience, target, resolved, winnerId (#192 over result), round.number / phase / judgeId / submittedBy / reveal,
// per player id, name, score, status, joinOrder, isHost, departure, progress and talk, plus the viewer's own id, turn (6.8's sit-out seat)
// and room code: own-only `you.roomCode` for a player and the host panel's `host.roomCode` for the host (LLD 2 section 4.2; a
// broadcast spectator has neither). Nothing private is read, so nothing private can reach a seat (the source guard in guard.test.ts enforces it).
import type { GameViewLoose } from "@dc/contracts";
import { isLeader, topScore } from "../game/leaders";
import type { AvatarTable } from "./avatarState";
import { assignSlots, viewerSlotOf } from "./slots";

export type Base = "lobby" | "writing" | "submitting" | "judging" | "over";
export type Layer = "pause" | "departure" | "spectator";
export type Departure = { round: number | null; withdrawn: boolean };
export type Progress = { saved: { red: number; green: number }; target: { red: number; green: number } };
/** A face-up card in the felt's pool: its submission id (the flip key) and its public text. No seat, ever. */
export type PoolCard = { submissionId: string; text: string };
/** The viewer's own play in the submitting pool (#238): their submission's card id and its submittedBy slot only. No text, pitch or seat. */
export type PoolOwn = { cardId: string; index: number };
/** The seat-less central pool (LLD 7 section 7.1a): face-down cards and the viewer's own face-up shape while submitting, the reveal in reveal order while judging. */
export type Pool = { faceDown: number; faceUp: PoolCard[]; own: PoolOwn | null };
/** One ranked final-standings row for the over result scene (#192): public player fields and whether it is the viewer. */
export type ResultRow = { id: string; name: string; score: number; joinOrder: number; isViewer: boolean };
/** The over result model (#192): ended flag, resolved winner (FINISHED only) and rows ranked score desc then joinOrder asc. */
export type ResultModel = { ended: boolean; winnerId: string | null; winnerName: string | null; rows: ResultRow[] };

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
  /** The seat's live table-talk emote id from `players[].talk` (#168), null when unset or departed. */
  talk: string | null;
  slot: number;
  /** Holds the top score (never at 0), from `players[].score` alone (#159). */
  leader: boolean;
  /** In `round.submittedBy`: a face-down card is in the pool. */
  played: boolean;
  /** The viewer's own seat while `you.turn` is `sit_out` (#165): dealt in next round, with no card this round. */
  sittingOut: boolean;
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
  /** The felt's central pool (#164): face-down cards or the public reveal, never a seat. */
  pool: Pool;
  /** ENDED, not FINISHED: the finished game never draws a result card (#192). */
  ended: boolean;
  /** The over result presentation (#192): winner from winnerId, all players ranked for the final standings. */
  result: ResultModel;
  /** #226: public player names by id for the felt result owner caption (`players[].name`), never card text or private fields. */
  names: Record<string, string>;
  /** #232: the room code from `you.roomCode` or `host.roomCode` only; null for a broadcast spectator. */
  roomCode: string | null;
  /** #232: whether the viewer is the host (audience host or a host seat), for the lobby label's waiting line. */
  viewerIsHost: boolean;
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
  // The sit-out state is the viewer's own turn only (the #144 list already carries it); no other seat knows who sits out beyond `status`.
  const sittingOut = view.audience === "player" && view.you.turn === "sit_out";
  const judgeId = view.round?.judgeId ?? null;
  const played = new Set(view.round?.submittedBy ?? []);
  const top = topScore(view.players);
  const seats = view.players
    .filter((p) => !displaced.has(p.id) && slotOf.has(p.id))
    .map((p): SeatModel => ({
      id: p.id, name: p.name, score: p.score, status: p.status, joinOrder: p.joinOrder, isHost: p.isHost,
      isJudge: p.id === judgeId, isViewer: p.id === viewerId, departure: p.departure, progress: p.progress,
      talk: p.departure !== null || p.status === "left" || p.status === "removed" ? null : p.talk ?? null,
      slot: slotOf.get(p.id)!, leader: isLeader(p, top), played: played.has(p.id), sittingOut: sittingOut && p.id === viewerId,
    }))
    .sort((a, b) => a.slot - b.slot);
  const spectating = view.audience === "spectator" || (view.audience === "host" && view.phase !== "LOBBY");
  const layers: Layer[] = [
    ...(view.paused ? (["pause"] as const) : []),
    ...(seats.some((s) => s.departure !== null) ? (["departure"] as const) : []),
    ...(spectating ? (["spectator"] as const) : []),
  ];
  // The pool reads `submittedBy` (a count), `reveal` (ids and public text) and, for the seated viewer's own play only (#238),
  // `you.yourSubmission.cardId` when they are in `submittedBy` while submitting; a pool card never carries a seat. The
  // reveal is public when judging starts (decision #175(a), KEEP).
  const base = baseOf(view.phase, view.round?.phase);
  const submittedBy = view.round?.submittedBy ?? [];
  let own: PoolOwn | null = null;
  if (base === "submitting" && view.audience === "player") {
    const index = submittedBy.indexOf(view.you.playerId);
    const cardId = index >= 0 ? view.you.yourSubmission?.cardId : undefined;
    if (cardId !== undefined) own = { cardId, index };
  }
  const pool: Pool = {
    faceDown: base === "submitting" ? submittedBy.length - (own === null ? 0 : 1) : 0,
    faceUp: base === "judging"
      ? (view.round?.reveal ?? []).map((c) => ({ submissionId: c.submissionId, text: c.text }))
      : [],
    own: base === "submitting" ? own : null,
  };
  const ended = view.phase === "ENDED";
  // #192: the over result ranks all players (departed included) by score descending then joinOrder ascending; `winnerId` is
  // read here only and resolves to a name from players[], never card text. ENDED carries no winner even if a doc has one.
  const winnerId = view.phase === "FINISHED" ? view.winnerId ?? null : null;
  const rows: ResultRow[] = view.players
    .map((p) => ({ id: p.id, name: p.name, score: p.score, joinOrder: p.joinOrder, isViewer: p.id === viewerId }))
    .sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);
  const result: ResultModel = { ended, winnerId, winnerName: rows.find((r) => r.id === winnerId)?.name ?? null, rows };
  const names: Record<string, string> = Object.fromEntries(view.players.map((p) => [p.id, p.name]));
  // #232: own-only `you.roomCode` for a player or the host panel's `host.roomCode` for the host; a broadcast spectator has neither.
  const roomCode = view.audience === "player" ? view.you.roomCode : view.audience === "host" ? view.host.roomCode : null;
  const viewerIsHost = view.audience === "host" || seats.some((s) => s.isViewer && s.isHost);
  return {
    base, layers, seats, viewerSlot: viewerSlotOf(view), n, judgeId,
    target: view.target, resolved: view.resolved,
    round: view.round === null ? null : { number: view.round.number, phase: view.round.phase },
    green: view.round?.green ?? null, pool, ended, result, names, roomCode, viewerIsHost,
  };
}

/** The neutral avatar snapshot (LLD 7 section 7.1a, #180): public seat fields with the emote string kept apart from its model name. */
export function avatarTableOf(model: TableModel): AvatarTable {
  return {
    base: model.base,
    judgeId: model.judgeId,
    seats: model.seats.map((s) => {
      const { talk } = s;
      return {
        id: s.id, status: s.status, isJudge: s.isJudge, played: s.played, score: s.score,
        gone: s.departure !== null || s.status === "left" || s.status === "removed", emote: talk,
      };
    }),
  };
}
