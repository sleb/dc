// Pure avatar states (LLD 7 section 7.1a, Seat model; #180, #181): expression, one-shot, pose and waiting-timing mapping
// from public table fields. It reads only the neutral snapshot that `selectTable.ts` projects (the emote reaches it as `emote`),
// never the view or a private field, and never the Over screen's winner field: the reaction is a `players[].score` rise, as 6.7 does.

export type Expression = "neutral" | "thinking" | "happy" | "sad" | "surprised";
export type OneShot = "join" | "submit" | "score" | "judge" | "emote" | "leave" | null;
export type Pose = "idle" | "writing" | "thinking" | "bored" | "impatient" | "still" | "toss";
export type Accent = "idle" | "writing" | "thinking" | "waiting" | "still";
export type AvatarState = { expression: Expression; oneShot: OneShot; loop: Pose; pose: Accent };

export type AvatarSeat = {
  id: string;
  status: string;
  isJudge: boolean;
  played: boolean;
  score: number;
  gone: boolean;
  emote: string | null;
};
export type AvatarTable = { base: string; judgeId: string | null; seats: AvatarSeat[] };

export const GRACE_MS = 3000;
export const IMPATIENT_MS = 20000;
export const SLEEP_MS = 60000;
export type Sighting = { key: string; at: number };
export type Sightings = Record<string, Sighting>;
export type Timing = { loops: Map<string, Pose>; sightings: Sightings; nextAt: number | null };

/** Departed is sad; a set emote overrides the resting expression; judge or writing thinks; a score rise is happy. */
export function expressionFor(seat: { status: string; isJudge: boolean; gone: boolean }, emote: string | null = null, scored = false): Expression {
  if (seat.gone) return "sad";
  if (emote !== null) return "surprised";
  if (seat.isJudge || seat.status === "writing") return "thinking";
  return scored ? "happy" : "neutral";
}

/** The semantic resting pose from public fields only (#181); `still` overrides pause/reduced motion and departed seats. */
export function restPoseFor(base: string, seat: AvatarSeat, still = false): Accent {
  if (still || seat.gone) return "still";
  if (seat.status === "writing") return "writing";
  if (seat.isJudge && (base === "submitting" || base === "judging")) return "thinking";
  if ((base === "writing" && seat.status === "ready") || (base === "submitting" && seat.played)) return "waiting";
  if (base === "submitting") return "thinking";
  return "idle";
}

/** The waiting loop at `elapsed` ms: grace 3 s, then bored, 20 s impatient, 60 s still; an emote replaces a waiting loop. */
function loopFor(rest: Accent, elapsed: number, emote: string | null): Pose {
  if (rest === "still") return "still";
  if (rest !== "waiting") return rest;
  if (emote !== null) return "idle";
  return elapsed >= SLEEP_MS ? "still" : elapsed >= IMPATIENT_MS ? "impatient" : elapsed >= GRACE_MS ? "bored" : "idle";
}

/** Pure injected-clock timing: first sighting at `now`, kept on an equal pose key, reset on any pose-key change. */
export function avatarTiming(table: AvatarTable, still: boolean, now: number, previous: Sightings = {}): Timing {
  const sightings: Sightings = {};
  const loops = new Map<string, Pose>();
  let nextAt: number | null = null;
  for (const seat of table.seats) {
    const rest = restPoseFor(table.base, seat, still);
    const key = `${table.base}:${seat.status}:${rest}`;
    const was = previous[seat.id];
    const at = was !== undefined && was.key === key ? was.at : now;
    sightings[seat.id] = { key, at };
    const elapsed = Math.max(0, now - at);
    loops.set(seat.id, loopFor(rest, elapsed, seat.emote));
    if (rest === "waiting" && seat.emote === null && elapsed < SLEEP_MS) {
      const next = elapsed < GRACE_MS ? at + GRACE_MS : elapsed < IMPATIENT_MS ? at + IMPATIENT_MS : at + SLEEP_MS;
      if (nextAt === null || next < nextAt) nextAt = next;
    }
  }
  return { loops, sightings, nextAt };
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

/** Per-seat states keyed by id. `still` (reduced motion, pause) and departed seats force a still frame and suppress every one-shot. */
export function avatarStatesFor(prev: AvatarTable | null, next: AvatarTable, still = false, loops?: ReadonlyMap<string, Pose>): Map<string, AvatarState> {
  const shots = oneShotsFor(prev, next);
  const timed = loops ?? avatarTiming(next, still, 0).loops;
  return new Map(next.seats.map((seat) => {
    const quiet = still || seat.gone;
    const oneShot = quiet ? null : shots[seat.id] ?? null;
    const rest = restPoseFor(next.base, seat, false);
    const loop = quiet ? "still" : timed.get(seat.id) ?? (rest === "waiting" ? "idle" : rest);
    const pose: Accent = seat.gone ? "still" : seat.emote !== null && rest === "waiting" ? "idle" : rest;
    return [seat.id, { expression: expressionFor(seat, seat.emote, oneShot === "score"), oneShot, loop, pose }];
  }));
}
