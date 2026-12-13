// The motion plan (LLD 7 section 7.1a, Transitions and Timing; #163): a pure function of the previous and the new view. It reads
// only the #144 whitelist paths it names below, plus the viewer's hand card ids and own player id (never a card's text), and
// emits tokens: ids, indices, ratios and timing, nothing a seat or a card could be paired with. 6.7 adds the result, reveal and
// winner motions to this union; `result` is here only so the cap can be tested on the literal 750 ms step of LLD 7.
import type { GameViewLoose } from "@dc/contracts";
import { assignSlots } from "../table/slots";

export type Easing = "ease-out" | "ease-in-out";
type Timing = { delay: number; duration: number; easing: Easing };
export type Motion = Timing & (
  | { kind: "fade" }
  | { kind: "seatFade"; id: string }
  | { kind: "glide"; id: string }
  | { kind: "meter"; id: string; from: number; to: number }
  | { kind: "greenFlip" }
  | { kind: "deal"; cardId: string; index: number }
  | { kind: "result" }
);
/** Departure, scene, result, green flip, deal, ... (LLD 7 Timing). 6.6 produces `scene`, `green` and `deal`; `result` is for 6.7. */
export const STEP_ORDER = ["scene", "result", "green", "deal"] as const;
export type StepName = (typeof STEP_ORDER)[number];
export type Step = { step: StepName; motions: Motion[] };
export type Plan = Step[];

export const CAP_MS = 1800;
export const DEAL_MAX = 7;
const FADE_MS = 250;
const METER_MS = 200;
const FLIP_MS = 400;
const DEAL = { stagger: 80, flight: 240 } as const;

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

/** `roundDoc` is the round doc of LLD 2 section 7, for 6.7's winner lift; nothing here reads it. */
export function planMotion(prevView: GameViewLoose | null, nextView: GameViewLoose | null, _roundDoc?: unknown): Plan {
  const prev = liveOf(prevView);
  const next = liveOf(nextView);
  if (prev === null || next === null) return [];
  const scene: Motion[] = [];
  const sameLobby = prev.phase === "LOBBY" && next.phase === "LOBBY";

  // One fade of the new screen when the round phase or the scene changed, whichever or both.
  if (prev.phase !== next.phase || (prev.round?.phase ?? null) !== (next.round?.phase ?? null)) scene.push({ kind: "fade", ...out(0, FADE_MS) });

  const before = new Set(prev.players.map((p) => p.id));
  if (sameLobby) for (const p of next.players) if (!before.has(p.id)) scene.push({ kind: "seatFade", id: p.id, ...out(0, FADE_MS) });

  // N rose (a join), or fell in the lobby (a leaver): the seats present in both views glide once. A departure or a displacement keeps N.
  const [nPrev, nNext] = [assignSlots(prev.players).n, assignSlots(next.players).n];
  if (nNext > nPrev || (sameLobby && nNext < nPrev)) for (const p of next.players) if (before.has(p.id)) scene.push({ kind: "glide", id: p.id, ...out(0, FADE_MS) });

  for (const p of next.players) {
    const was = prev.players.find((q) => q.id === p.id)?.progress ?? null;
    const now = p.progress;
    if (was !== null && now !== null && now.saved.red > was.saved.red && now.target.red > 0) {
      scene.push({ kind: "meter", id: p.id, from: was.saved.red / now.target.red, to: now.saved.red / now.target.red, ...out(0, METER_MS) });
    }
  }

  const green: Motion[] = [];
  const [numberBefore, numberNow] = [prev.round?.number ?? 0, next.round?.number ?? 0];
  const idNow = next.round?.green?.id ?? null;
  if (numberNow > numberBefore && idNow !== null && idNow !== (prev.round?.green?.id ?? null)) green.push({ kind: "greenFlip", delay: 0, duration: FLIP_MS, easing: "ease-in-out" });

  const had = new Set(handIds(prev));
  const gained = handIds(next).flatMap((id, index) => (had.has(id) ? [] : [{ id, index }])).slice(0, DEAL_MAX);
  const deal: Motion[] = gained.map(({ id, index }, i) => ({ kind: "deal", cardId: id, index, ...out(i * DEAL.stagger, DEAL.flight) }));

  const steps: Plan = [{ step: "scene", motions: scene }, { step: "green", motions: green }, { step: "deal", motions: deal }];
  return steps.filter((s) => s.motions.length > 0);
}
