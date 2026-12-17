// The motion plan (LLD 7 section 7.1a, Transitions and Timing; #163, #164): a pure function of the previous and the new view. It
// reads only the #144 whitelist paths it names below, the viewer's hand card ids and own player id (never a card's text) and, for
// the winner lift, `winnerCardId` of the resolved round doc; it emits tokens: ids, indices, ratios and timing, nothing a seat or a
// card could be paired with.
import type { GameViewLoose, RoundDocLoose } from "@dc/contracts";
import { assignSlots } from "../table/slots";

export type Easing = "ease-out" | "ease-in-out";
type Timing = { delay: number; duration: number; easing: Easing };
export type Motion = Timing & (
  | { kind: "fade" }
  | { kind: "dim"; on: boolean }
  | { kind: "seatFade"; id: string }
  | { kind: "departFade"; id: string }
  | { kind: "dissolve" }
  | { kind: "glide"; id: string }
  | { kind: "meter"; id: string; from: number; to: number }
  | { kind: "talkPop"; id: string }
  | { kind: "greenFlip" }
  | { kind: "deal"; cardId: string; index: number }
  | { kind: "winnerLift"; submissionId: string }
  | { kind: "winnerOwner" }
  | { kind: "winnerBurst"; submissionId: string }
  | { kind: "scoreTick"; id: string }
  | { kind: "poolArrive"; id: string; index: number }
  | { kind: "revealFlip"; submissionId: string; index: number }
);
/** The fixed order of LLD 7 Timing: departure, scene, result, green, deal, pool, reveal (#192 removed the over fold). */
export const STEP_ORDER = ["departure", "scene", "result", "green", "deal", "pool", "reveal"] as const;
export type StepName = (typeof STEP_ORDER)[number];
export type Step = { step: StepName; motions: Motion[] };
export type Plan = Step[];

export const CAP_MS = 1800;
export const DEAL_MAX = 7;
const FADE_MS = 250;
const METER_MS = 200;
const TALK_MS = 200;
const FLIP_MS = 400;
const DEAL = { stagger: 80, flight: 240 } as const;
const RESULT = { lift: 500, ownerDelay: 250, owner: 250, burst: 300, tick: 250 } as const;
const POOL = { stagger: 60, flight: 300 } as const;
const REVEAL = { stagger: 120, flip: 300 } as const;

const out = (delay: number, duration: number): Timing => ({ delay, duration, easing: "ease-out" });

export const stepMs = (s: Step): number => s.motions.reduce((longest, m) => Math.max(longest, m.delay + m.duration), 0);
export const planMs = (plan: Plan): number => plan.reduce((sum, s) => sum + stepMs(s), 0);

/** A plan longer than the cap has every delay and duration multiplied by cap / length, so it lasts exactly the cap; else unchanged. */
export function capPlan(plan: Plan, cap: number = CAP_MS): Plan {
  const total = planMs(plan);
  if (total <= cap) return plan;
  const k = cap / total;
  return plan.map((s) => ({ step: s.step, motions: s.motions.map((m) => ({ ...m, delay: m.delay * k, duration: m.duration * k })) }));
}

type Live = Extract<GameViewLoose, { kind: "live" }>;
const liveOf = (v: GameViewLoose | null): Live | null => (v !== null && v.kind === "live" ? v : null);
const handIds = (v: Live): string[] => (v.audience === "player" ? v.you.hand.map((c) => c.id) : []);

/** The doc-dependent part of the result step: the winner lift, plus owner naming and pixel burst on FINISHED, read from the
 *  winning card in the previous view's reveal. A missing doc (or no matching reveal card) emits nothing here. */
function liftMotions(prev: Live, next: Live, roundDoc: RoundDocLoose | null): Motion[] {
  if (next.resolved <= prev.resolved) return [];
  const motions: Motion[] = [];
  const won = roundDoc === null ? null : (prev.round?.reveal ?? []).find((c) => c.submissionId === roundDoc.winnerCardId) ?? null;
  if (won !== null) {
    motions.push({ kind: "winnerLift", submissionId: won.submissionId, ...out(0, RESULT.lift) });
    if (next.phase === "FINISHED") {
      motions.push({ kind: "winnerOwner", ...out(RESULT.ownerDelay, RESULT.owner) });
      motions.push({ kind: "winnerBurst", submissionId: won.submissionId, ...out(0, RESULT.burst) });
    }
  }
  return motions;
}

/** The result step (LLD 7 Timing, Scenes result and over): the lift, owner and pixel burst need the round doc and the
 *  previous reveal; the tick needs only the scores. Owner naming and the burst are the final FINISHED result only. */
function resultMotions(prev: Live, next: Live, roundDoc: RoundDocLoose | null): Motion[] {
  if (next.resolved <= prev.resolved) return [];
  const motions = liftMotions(prev, next, roundDoc);
  // The winner is the seat whose score rose (scores can fall when a leaver's points leave with them: a fall is never a win).
  for (const p of next.players) {
    const was = prev.players.find((q) => q.id === p.id)?.score;
    if (was !== undefined && p.score > was) motions.push({ kind: "scoreTick", id: p.id, delay: RESULT.lift, duration: RESULT.tick, easing: "ease-out" });
  }
  return motions;
}

/** `roundDoc` is `rounds/{resolved}` (LLD 2 section 7), read for `winnerCardId` only; absent until the doc arrives. */
export function planMotion(prevView: GameViewLoose | null, nextView: GameViewLoose | null, roundDoc?: RoundDocLoose | null): Plan {
  const prev = liveOf(prevView);
  const next = liveOf(nextView);
  if (prev === null || next === null) return [];
  const scene: Motion[] = [];
  const depart: Motion[] = [];
  const sameLobby = prev.phase === "LOBBY" && next.phase === "LOBBY";
  // The over base (#192): single-layer result presentation, so entering it has no fold or generic scene fade; FINISHED
  // gets only the result step and no card motion plays once it is the previous base.
  const over = next.phase === "FINISHED" || next.phase === "ENDED";
  const overPrev = prev.phase === "FINISHED" || prev.phase === "ENDED";

  // A seat that left fades in place before anything else plays. `withdrawn` means the seat had played this round, not that its
  // card is still in the pool (a host removeCard may already have taken it), so the dissolve also needs the pool to shrink; the
  // diff cannot single out the card without pairing it to a seat, so one in-place dissolve plays per view, never toward a seat.
  const shrank = (a: readonly unknown[] | null | undefined, b: readonly unknown[] | null | undefined) => (a?.length ?? 0) > (b?.length ?? 0);
  const poolShrank = shrank(prev.round?.submittedBy, next.round?.submittedBy) || shrank(prev.round?.reveal, next.round?.reveal);
  let withdrew = false;
  for (const p of next.players) {
    const was = prev.players.find((q) => q.id === p.id)?.departure ?? null;
    if (was !== null || p.departure === null) continue;
    depart.push({ kind: "departFade", id: p.id, ...out(0, FADE_MS) });
    if (p.departure.withdrawn) withdrew = true;
  }
  if (withdrew && poolShrank) depart.push({ kind: "dissolve", ...out(0, FADE_MS) });

  // One fade of the new screen when the round phase or the scene changed, whichever or both; the over base has no scene fade.
  if (!over && (prev.phase !== next.phase || (prev.round?.phase ?? null) !== (next.round?.phase ?? null))) scene.push({ kind: "fade", ...out(0, FADE_MS) });

  // Pause dims the decorative felt surface, each present avatar and each played outline by opacity only (LLD 7 section 7.1a,
  // Scene pause); the felt wrapper (which holds the green card and the text-free pool shapes), the seat list and text never dim.
  if (prev.paused !== next.paused) scene.push({ kind: "dim", on: next.paused, ...out(0, FADE_MS) });

  const before = new Set(prev.players.map((p) => p.id));
  // A new seat that does not raise N (a displacement at ten, or any lobby join) fades in at its slot; a join that raises N glides.
  const [nPrev, nNext] = [assignSlots(prev.players).n, assignSlots(next.players).n];
  for (const p of next.players) if (!before.has(p.id) && (sameLobby || nNext <= nPrev)) scene.push({ kind: "seatFade", id: p.id, ...out(0, FADE_MS) });

  // N rose (a join), or fell in the lobby (a leaver): the seats present in both views glide once. A departure or a displacement keeps N.
  if (nNext > nPrev || (sameLobby && nNext < nPrev)) for (const p of next.players) if (before.has(p.id)) scene.push({ kind: "glide", id: p.id, ...out(0, FADE_MS) });

  for (const p of next.players) {
    const was = prev.players.find((q) => q.id === p.id)?.progress ?? null;
    const now = p.progress;
    if (was !== null && now !== null && now.saved.red > was.saved.red && now.target.red > 0) {
      scene.push({ kind: "meter", id: p.id, from: was.saved.red / now.target.red, to: now.saved.red / now.target.red, ...out(0, METER_MS) });
    }
  }

  // #168: a seat's talk becoming non-null pops its bubble in the scene step (200 ms); a clear, an equal re-apply and a first view do not.
  for (const p of next.players) {
    const was = prev.players.find((q) => q.id === p.id)?.talk ?? null;
    if (was === null && p.talk !== null) scene.push({ kind: "talkPop", id: p.id, ...out(0, TALK_MS) });
  }

  // ENDED has no result even when resolved rose (the host can end a game mid-round and no result is invented); a later or
  // re-delivered over view has already shown its result, so it plays nothing either.
  const result = overPrev || next.phase === "ENDED" ? [] : resultMotions(prev, next, roundDoc ?? null);

  const green: Motion[] = [];
  const [numberBefore, numberNow] = [prev.round?.number ?? 0, next.round?.number ?? 0];
  const idNow = next.round?.green?.id ?? null;
  if (numberNow > numberBefore && idNow !== null && idNow !== (prev.round?.green?.id ?? null)) green.push({ kind: "greenFlip", delay: 0, duration: FLIP_MS, easing: "ease-in-out" });

  const had = new Set(handIds(prev));
  const gained = handIds(next).flatMap((id, index) => (had.has(id) ? [] : [{ id, index }])).slice(0, DEAL_MAX);
  const deal: Motion[] = gained.map(({ id, index }, i) => ({ kind: "deal", cardId: id, index, ...out(i * DEAL.stagger, DEAL.flight) }));

  // Each new play flies face down from its seat to a pool slot, in joinOrder (submittedBy is sorted by joinOrder too, so the pool
  // slot is just its index; the reveal below is a different order). Only a SUBMITTING next view can observe an arrival: the
  // JUDGING pool is the reveal, and a flight over it would pair a seat with a face-up card (WC5). Two views coalescing (an
  // own-action response and the round-close snapshot) therefore play no arrival. Arrival order never reaches the reveal.
  const submittedBefore = new Set(prev.round?.submittedBy ?? []);
  const submitted = next.round?.submittedBy ?? [];
  const joinOrder = new Map(next.players.map((p) => [p.id, p.joinOrder]));
  const arrivals = over || next.round?.phase !== "SUBMITTING" ? [] : submitted.filter((id) => !submittedBefore.has(id)).sort((a, b) => (joinOrder.get(a) ?? 0) - (joinOrder.get(b) ?? 0));
  const pool: Motion[] = arrivals.map((id, i) => ({ kind: "poolArrive", id, index: submitted.indexOf(id), ...out(i * POOL.stagger, POOL.flight) }));

  // The reveal flips in `reveal` order, keyed by submissionId only: the pool was rebuilt, so no seat is ever paired with a card.
  const revealBefore = new Set((prev.round?.reveal ?? []).map((c) => c.submissionId));
  const reveal: Motion[] = over ? [] : (next.round?.reveal ?? []).flatMap((c, i) =>
    revealBefore.has(c.submissionId) ? [] : [{ kind: "revealFlip", submissionId: c.submissionId, index: i, delay: i * REVEAL.stagger, duration: REVEAL.flip, easing: "ease-in-out" }],
  );

  const steps: Plan = [
    { step: "departure", motions: depart },
    { step: "scene", motions: scene },
    { step: "result", motions: result },
    { step: "green", motions: green },
    { step: "deal", motions: deal },
    { step: "pool", motions: pool },
    { step: "reveal", motions: reveal },
  ];
  return steps.filter((s) => s.motions.length > 0);
}


/** #198 review: the round doc can arrive after the raised view, as an equal-pair offer for the same resolved rise. Emits
 *  only the deferred result motions (lift, plus owner and burst on FINISHED), never the tick or the other diffed steps. */
export function lateResultMotion(prevView: GameViewLoose | null, nextView: GameViewLoose | null, roundDoc?: RoundDocLoose | null): Plan {
  const prev = liveOf(prevView);
  const next = liveOf(nextView);
  if (prev === null || next === null || roundDoc == null) return [];
  if (next.phase === "ENDED" || prev.phase === "FINISHED" || prev.phase === "ENDED") return [];
  const motions = liftMotions(prev, next, roundDoc);
  return motions.length === 0 ? [] : [{ step: "result", motions }];
}
