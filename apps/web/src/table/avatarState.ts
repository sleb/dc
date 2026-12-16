// Pure avatar states (LLD 7 section 7.1a, Seat model; #180): the expression and one-shot mapping from public table fields.
// It reads only the neutral snapshot that `selectTable.ts` projects (the emote reaches it as `emote`), never the view or a private
// field, and never the Over screen's winner field: the reaction is a `players[].score` rise, as 6.7 does. #181 extends Expression/OneShot
// with writing/bored/impatient/toss pose values and layers its loops and injected clock over this same seam.

export type Expression = "neutral" | "thinking" | "happy" | "sad" | "surprised";
export type OneShot = "join" | "submit" | "score" | "judge" | "emote" | "leave" | null;
export type AvatarState = { expression: Expression; oneShot: OneShot; loop: "idle" | "still" };

export type AvatarSeat = {
  id: string;
  status: string;
  isJudge: boolean;
  played: boolean;
  score: number;
  gone: boolean;
  emote: string | null;
};
export type AvatarTable = { judgeId: string | null; seats: AvatarSeat[] };

/** Departed is sad; a set emote overrides the resting expression; judge or writing thinks; a score rise is happy. */
export function expressionFor(seat: { status: string; isJudge: boolean; gone: boolean }, emote: string | null = null, scored = false): Expression {
  if (seat.gone) return "sad";
  if (emote !== null) return "surprised";
  if (seat.isJudge || seat.status === "writing") return "thinking";
  return scored ? "happy" : "neutral";
}

/** One-shot transitions between two snapshots; the first view (null) and an equal view play none. */
export function oneShotsFor(prev: AvatarTable | null, next: AvatarTable): Record<string, OneShot> {
  const out: Record<string, OneShot> = {};
  for (const seat of next.seats) {
    out[seat.id] = null;
    if (prev === null) continue;
    const was = prev.seats.find((p) => p.id === seat.id);
    if (was === undefined) out[seat.id] = "join";
    else if (seat.gone && !was.gone) out[seat.id] = "leave";
    else if (was.emote === null && seat.emote !== null) out[seat.id] = "emote";
    else if (next.judgeId !== prev.judgeId && next.judgeId === seat.id) out[seat.id] = "judge";
    else if (!was.played && seat.played) out[seat.id] = "submit";
    else if (seat.score > was.score) out[seat.id] = "score";
  }
  return out;
}

/** Per-seat states keyed by id. `still` (reduced motion, pause) forces a still frame and suppresses every one-shot. */
export function avatarStatesFor(prev: AvatarTable | null, next: AvatarTable, still = false): Map<string, AvatarState> {
  const shots = oneShotsFor(prev, next);
  return new Map(next.seats.map((seat) => {
    const oneShot = still ? null : shots[seat.id] ?? null;
    const quiet = still || seat.gone;
    return [seat.id, { expression: expressionFor(seat, seat.emote, oneShot === "score"), oneShot, loop: quiet ? "still" : "idle" }];
  }));
}
