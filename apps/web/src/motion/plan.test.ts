import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { GameViewLoose } from "@dc/contracts";
import { roundDoc } from "../../test/fixtures";
import { HAND_MARKER, pid, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import { assignSlots } from "../table/slots";
import { capPlan, CAP_MS, lateResultMotion, planMotion, planMs, stepMs, STEP_ORDER, type Motion, type Plan } from "./plan";

// MO1 to MO8, MO10, MO17 to MO22 (LLD 7 section 7.1a, Transitions and Timing; #163, #164): the plan is a pure function of two views.
type Live = Extract<GameViewLoose, { kind: "live" }>;
type Patch = { phase?: string; round?: Partial<NonNullable<Live["round"]>> | null; hand?: number; players?: Live["players"]; paused?: boolean; resolved?: number };
const view = (o: TableViewOptions, patch: Patch = {}): GameViewLoose => {
  const base = tableViewOf(o) as Live;
  const next = { ...base, ...(patch.phase !== undefined && { phase: patch.phase }), ...(patch.players !== undefined && { players: patch.players }), ...(patch.resolved !== undefined && { resolved: patch.resolved }), ...(patch.paused !== undefined && { paused: patch.paused }) } as Live;
  if (patch.round === null) (next as { round: unknown }).round = null;
  else if (patch.round !== undefined) (next as { round: unknown }).round = { ...base.round!, ...patch.round };
  if (patch.hand !== undefined && next.audience === "player") {
    (next as { you: unknown }).you = { ...next.you, hand: Array.from({ length: patch.hand }, (_, i) => ({ id: `c_hand${String(i).padStart(7, "0")}`, text: `${HAND_MARKER}-${i}` })) };
  }
  return next;
};
const PLAYING = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
const all = (plan: Plan): Motion[] => plan.flatMap((s) => s.motions);
const kinds = (plan: Plan) => all(plan).map((m) => m.kind);
const green = (id: string | null, number: number) => ({ number, green: id === null ? null : { id, text: "g" } }) as NonNullable<Patch["round"]>;

describe("green flip (MO1)", () => {
  test("round.number rises and round.green.id changes: one 400 ms ease-in-out flip, null to 1 included", () => {
    for (const from of [null, "c_green00001"]) {
      const plan = planMotion(view(PLAYING, { round: green(from, from === null ? 0 : 1) }), view(PLAYING, { round: green("c_green00002", 2) }));
      expect(plan.map((s) => s.step)).toEqual(["green"]);
      expect(all(plan)).toEqual([{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }]);
    }
  });
  test("no flip when only the number rises, only the card changes, or the round falls", () => {
    expect(kinds(planMotion(view(PLAYING, { round: green("c_green00001", 1) }), view(PLAYING, { round: green("c_green00001", 2) })))).not.toContain("greenFlip");
    expect(kinds(planMotion(view(PLAYING, { round: green("c_green00001", 2) }), view(PLAYING, { round: green("c_green00002", 2) })))).not.toContain("greenFlip");
    expect(kinds(planMotion(view(PLAYING, { round: green("c_green00001", 3) }), view(PLAYING, { round: green("c_green00002", 2) })))).not.toContain("greenFlip");
  });
});

describe("deal (MO2, MO10)", () => {
  const empty = view({ ...PLAYING, viewerSubmitted: true });
  test("new hand ids fly in hand order: delay i x 80, 240 ms ease-out, tokens are ids and indices only", () => {
    const plan = planMotion(empty, view(PLAYING, { hand: 4 }));
    expect(plan.map((s) => s.step)).toEqual(["deal"]);
    expect(all(plan)).toEqual([0, 1, 2, 3].map((i) => ({ kind: "deal", cardId: `c_hand${String(i).padStart(7, "0")}`, index: i, delay: i * 80, duration: 240, easing: "ease-out" })));
    expect(JSON.stringify(plan)).not.toContain(HAND_MARKER);
  });
  test("at most 7 cards fly, however many arrive", () => {
    expect(all(planMotion(empty, view(PLAYING, { hand: 12 }))).length).toBe(7);
  });
  test("only the gained ids fly; none when the hand did not gain, for a judge's empty hand, or for a spectator", () => {
    const six = view(PLAYING, { hand: 6 });
    const seven = view(PLAYING, { hand: 7 });
    const dealt = all(planMotion(six, seven));
    expect(dealt.map((m) => (m as { index: number }).index)).toEqual([6]);
    expect(dealt[0]!.delay).toBe(0);
    expect(planMotion(seven, six)).toEqual([]);
    expect(planMotion(seven, seven)).toEqual([]);
    expect(planMotion(empty, view({ ...PLAYING, viewerIndex: 1 }))).toEqual([]);
    expect(planMotion(view({ ...PLAYING, audience: "spectator" }), view({ ...PLAYING, audience: "spectator" }))).toEqual([]);
  });
  test("MO10 a view with no gain has no deal tokens, and no token carries more than ids, indices and timing", () => {
    const keys = new Set(all(planMotion(empty, view(PLAYING, { hand: 7 }))).flatMap((m) => Object.keys(m)));
    expect([...keys].sort()).toEqual(["cardId", "delay", "duration", "easing", "index", "kind"]);
  });
});

describe("writing meter (MO3)", () => {
  const writing = (saved: Record<number, number>) => view({ n: 4, phase: "WRITING", saved });
  test("a seat's saved red count that grows gets a 200 ms meter motion for that seat", () => {
    const plan = planMotion(writing({ 1: 2 }), writing({ 1: 5 }));
    expect(plan.map((s) => s.step)).toEqual(["scene"]);
    expect(all(plan)).toEqual([{ kind: "meter", id: "p_aaaaaaab", from: 0.2, to: 0.5, delay: 0, duration: 200, easing: "ease-out" }]);
  });
  test("no motion on a fall, no change, or a seat whose progress was null", () => {
    expect(planMotion(writing({ 1: 5 }), writing({ 1: 2 }))).toEqual([]);
    expect(planMotion(writing({ 1: 5 }), writing({ 1: 5 }))).toEqual([]);
    expect(planMotion(view({ n: 4, phase: "WRITING", ready: [1] }), writing({ 1: 5 }))).toEqual([]);
  });
});

// #168 V3: a newly set non-null talk pops that seat's bubble in the scene step; clears, equal re-applies and first views do not.
describe("talk bubble pop (#168)", () => {
  const talking = (talk: Record<number, string | null>, extra: Partial<TableViewOptions> = {}) =>
    view({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", ...extra, talk });
  test("null to non-null talk on one or more seats emits one 200 ms talkPop per seat in players[] order", () => {
    const plan = planMotion(talking({}), talking({ 2: "Nice", 0: "Ha!" }));
    expect(plan.map((s) => s.step)).toEqual(["scene"]);
    expect(all(plan)).toEqual([
      { kind: "talkPop", id: pid(0), delay: 0, duration: 200, easing: "ease-out" },
      { kind: "talkPop", id: pid(2), delay: 0, duration: 200, easing: "ease-out" },
    ]);
    expect(JSON.stringify(plan)).not.toContain(HAND_MARKER);
    expect(JSON.stringify(plan)).not.toMatch(/c_|submissionId|cardId/);
  });
  test("a clear, equal re-apply, first view and a different already-talking emote emit no pop", () => {
    expect(planMotion(talking({ 1: "Nice" }), talking({ 1: null }))).toEqual([]);
    expect(planMotion(talking({ 1: "Nice" }), talking({ 1: "Nice" }))).toEqual([]);
    expect(planMotion(talking({ 1: "Nice" }), { ...talking({ 1: "Nice" }), version: 10 } as GameViewLoose)).toEqual([]);
    expect(planMotion(null, talking({ 1: "Nice" }))).toEqual([]);
    expect(planMotion(talking({ 1: "Nice" }), talking({ 1: "GG" }))).toEqual([]);
  });
  test("talk pop sits in the existing scene step alongside another scene motion and never reads a hand or card", () => {
    const plan = planMotion(talking({}), talking({ 1: "Nice" }, { paused: true }));
    expect(plan.map((s) => s.step)).toEqual(["scene"]);
    expect(kinds(plan)).toEqual(["dim", "talkPop"]);
    const keys = new Set(all(plan).filter((m) => m.kind === "talkPop").flatMap((m) => Object.keys(m)));
    expect([...keys].sort()).toEqual(["delay", "duration", "easing", "id", "kind"]);
  });
});

describe("crossfades (MO4)", () => {
  test("a round-phase change or a scene change fades the new screen in over 250 ms; both in one view is one fade", () => {
    const fade: Motion = { kind: "fade", delay: 0, duration: 250, easing: "ease-out" };
    const fades = (a: GameViewLoose, b: GameViewLoose) => all(planMotion(a, b)).filter((m) => m.kind === "fade");
    expect(fades(view(PLAYING), view({ ...PLAYING, roundPhase: "JUDGING" }))).toEqual([fade]);
    expect(fades(view({ n: 5, phase: "LOBBY" }), view({ n: 5, phase: "WRITING" }))).toEqual([fade]);
    // both the scene and the round phase change here (and the round starts), still one fade
    expect(fades(view({ n: 5, phase: "WRITING" }), view(PLAYING))).toEqual([fade]);
    expect(planMotion(view(PLAYING), view(PLAYING))).toEqual([]);
  });
});

describe("lobby fade and N glide (MO5)", () => {
  const lobby = (n: number, extra: Partial<TableViewOptions> = {}) => view({ n, phase: "LOBBY", ...extra });
  test("a new lobby seat fades in; the existing seats glide because N rose", () => {
    const plan = planMotion(lobby(3), lobby(4));
    expect(all(plan).filter((m) => m.kind === "seatFade")).toEqual([{ kind: "seatFade", id: "p_aaaaaaad", delay: 0, duration: 250, easing: "ease-out" }]);
    expect(all(plan).filter((m) => m.kind === "glide").map((m) => (m as { id: string }).id)).toEqual(["p_aaaaaaaa", "p_aaaaaaab", "p_aaaaaaac"]);
    expect(all(plan).filter((m) => m.kind === "glide")[0]).toMatchObject({ delay: 0, duration: 250, easing: "ease-out" });
  });
  test("a lobby leaver lowers N and glides the rest, with no fade", () => {
    const plan = planMotion(lobby(4), lobby(3));
    expect(kinds(plan)).toEqual(["glide", "glide", "glide"]);
  });
  test("a late joiner mid-game glides but does not fade (ruling 9)", () => {
    const plan = planMotion(view({ ...PLAYING }), view({ ...PLAYING, n: 6 }));
    expect(kinds(plan)).toEqual(Array(5).fill("glide"));
  });
  test("a departure and a displacement never glide; a mid-game leaver fades but does not glide", () => {
    expect(kinds(planMotion(view(PLAYING), view({ ...PLAYING, departed: [3] }))).filter((k) => k !== "departFade" && k !== "dissolve")).toEqual([]);
    const before = view({ ...PLAYING, n: 10, departed: [4] });
    const after = view({ ...PLAYING, n: 10, departed: [4] }, { players: [...(before as Live).players, { ...(before as Live).players[0]!, id: pid(10), joinOrder: 10, isHost: false, status: "writing", departure: null }] });
    expect(assignSlots((after as Live).players).n).toBe(assignSlots((before as Live).players).n);
    expect(kinds(planMotion(before, after))).not.toContain("glide");
  });
});

describe("steps and the cap (MO6, MO7)", () => {
  const m = (delay: number, duration: number): Motion => ({ kind: "deal", cardId: "c", index: 0, delay, duration, easing: "ease-out" });
  // The 750 ms result step of LLD 7 Timing, as the lift plus tick it now is.
  const result: Motion = { kind: "winnerLift", submissionId: "c", delay: 0, duration: 750, easing: "ease-out" };
  test("a step is its longest delay plus duration; a plan is the sum", () => {
    expect(stepMs({ step: "deal", motions: [m(0, 100), m(80, 240), m(160, 100)] })).toBe(320);
    expect(planMs([{ step: "result", motions: [result] }, { step: "deal", motions: [m(0, 100), m(480, 240)] }])).toBe(750 + 720);
    expect(planMs([])).toBe(0);
  });
  test("a plan from planMotion runs scene, then green, then deal", () => {
    const plan = planMotion(view({ ...PLAYING, viewerSubmitted: true }, { round: green("c_green00001", 1), phase: "WRITING" }), view(PLAYING, { hand: 7 }));
    expect(plan.map((s) => s.step)).toEqual(["scene", "green", "deal"]);
    expect(planMs(plan)).toBe(250 + 400 + 720);
  });
  const worst: Plan = [
    { step: "result", motions: [result] },
    { step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 400, easing: "ease-in-out" }] },
    { step: "deal", motions: Array.from({ length: 7 }, (_, i) => m(i * 80, 240)) },
  ];
  test("MO7 the worst case, 750 + 400 + 720 = 1870 ms, scales to exactly 1800 ms by 1800/1870", () => {
    expect(planMs(worst)).toBe(1870);
    const capped = capPlan(worst);
    expect(planMs(capped)).toBeCloseTo(CAP_MS, 9);
    expect(capped[0]!.motions[0]!.duration).toBeCloseTo(750 * (1800 / 1870), 9);
    expect(capped[2]!.motions[6]!.delay).toBeCloseTo(480 * (1800 / 1870), 9);
    expect(capped.map((s) => s.step)).toEqual(["result", "green", "deal"]);
  });
  test("MO7 a plan at or under 1800 ms is returned unchanged", () => {
    const exact: Plan = [{ step: "result", motions: [result] }, { step: "green", motions: [{ kind: "greenFlip", delay: 0, duration: 1050, easing: "ease-in-out" }] }];
    expect(planMs(exact)).toBe(1800);
    expect(capPlan(exact)).toEqual(exact);
    expect(capPlan([])).toEqual([]);
  });
  test("MO7 property: any plan ends at most 1800 ms, keeps step order, and is deterministic", () => {
    const motion = fc.record({ delay: fc.integer({ min: 0, max: 900 }), duration: fc.integer({ min: 1, max: 900 }) }).map(({ delay, duration }) => m(delay, duration));
    const step = fc.record({ step: fc.constantFrom("scene", "result", "green", "deal"), motions: fc.array(motion, { minLength: 1, maxLength: 7 }) });
    fc.assert(fc.property(fc.array(step, { maxLength: 6 }), (plan) => {
      const capped = capPlan(plan as Plan);
      expect(planMs(capped)).toBeLessThanOrEqual(CAP_MS + 1e-6);
      expect(capped.map((s) => s.step)).toEqual(plan.map((s) => s.step));
      expect(capPlan(plan as Plan)).toEqual(capped);
    }));
  });
  test("MO10 deal count never exceeds 7 whatever the hands", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 20 }), (a, b) => {
      expect(all(planMotion(view(PLAYING, { hand: a }), view(PLAYING, { hand: b }))).filter((x) => x.kind === "deal").length).toBeLessThanOrEqual(7);
    }));
  });
});

// MO17 to MO22 (#164; LLD 7 section 7.1a, Transitions): plays, the reveal, the winner and departures.
const SUBMITTING = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
const JUDGING = { n: 5, phase: "PLAYING", roundPhase: "JUDGING" } as const;
const revealIds = (v: GameViewLoose) => (v as Live).round?.reveal?.map((c) => c.submissionId) ?? [];

describe("seat to pool (MO17, V1)", () => {
  test("each id new to round.submittedBy gets a 60 ms stagger flight of 300 ms; the delay follows joinOrder and the index is its pool slot", () => {
    const plan = planMotion(view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [3, 1, 0] }));
    expect(plan.map((s) => s.step)).toEqual(["pool"]);
    expect(all(plan)).toEqual([
      { kind: "poolArrive", id: pid(1), index: 1, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "poolArrive", id: pid(3), index: 2, delay: 60, duration: 300, easing: "ease-out" },
    ]);
  });
  test("no token is added when submittedBy did not grow, and no arrival carries a card id or a text", () => {
    expect(planMotion(view({ ...SUBMITTING, played: [0, 1] }), view({ ...SUBMITTING, played: [1, 0] }))).toEqual([]);
    const plan = planMotion(view({ ...SUBMITTING, played: [] }), view({ ...SUBMITTING, played: [0, 1, 3] }));
    expect(JSON.stringify(plan)).not.toContain("c_");
    expect(JSON.stringify(plan)).not.toContain(HAND_MARKER);
  });
  // Review 4908998307: two views can reach one render (an own-action response and the round-close snapshot), so the pair
  // goes straight from SUBMITTING to JUDGING. Arrivals are only observable in SUBMITTING; the JUDGING pool is the reveal,
  // and a flight onto it would pair a seat with a face-up card (WC5 anonymity).
  test("a coalesced SUBMITTING to JUDGING pair plays no arrival, even with ids the previous view did not have", () => {
    const prev = view({ ...SUBMITTING, played: [] });
    const next = view({ ...JUDGING, played: [0, 1, 3] });
    const plan = planMotion(prev, next);
    expect(plan.map((s) => s.step)).toEqual(["scene", "reveal"]);
    expect(kinds(plan)).not.toContain("poolArrive");
    expect(kinds(plan)).toEqual(["fade", "revealFlip", "revealFlip", "revealFlip"]);
  });
});

describe("pool rebuild and reveal flip (MO18, V2, V3)", () => {
  test("SUBMITTING to JUDGING plays no pool motion: the pool is replaced, then the reveal flips in reveal order, 120 ms stagger and 300 ms each", () => {
    const prev = view({ ...SUBMITTING, played: [0, 1, 3] });
    const next = view({ ...JUDGING, played: [0, 1, 3], revealOrder: [2, 0, 1] });
    const plan = planMotion(prev, next);
    expect(plan.map((s) => s.step)).toEqual(["scene", "reveal"]);
    expect(kinds(plan)).not.toContain("poolArrive");
    const ids = revealIds(next);
    expect(all(plan).filter((m) => m.kind === "revealFlip")).toEqual(ids.map((submissionId, i) => ({ kind: "revealFlip", submissionId, index: i, delay: i * 120, duration: 300, easing: "ease-in-out" })));
  });
  test("a reveal that did not change replays nothing; only cards new to the reveal flip", () => {
    const judging = view({ ...JUDGING, played: [0, 1, 3] });
    expect(planMotion(judging, judging)).toEqual([]);
    const withMore = view({ ...JUDGING, played: [0, 1, 2, 3] });
    const flips = all(planMotion(judging, withMore)).filter((m) => m.kind === "revealFlip");
    expect(flips.map((m) => m.submissionId)).toEqual(revealIds(withMore).slice(3));
  });
});

describe("winner lift and score tick (MO21, V4, V5)", () => {
  // A real leaver in the same view as another seat's win (review 4908998551): the leaver (seat 3) played and now departs, its
  // card leaves the reveal and its 3 points leave with it, while seat 0 rises to 1. The judge (seat 1) neither plays nor wins.
  const played = [0, 2, 3];
  const prev = view({ ...JUDGING, played, scores: { 0: 0, 3: 3 } }, { resolved: 1 });
  const next = view({ ...JUDGING, played, departed: [3], revealOrder: [0, 1], scores: { 0: 1 } }, { resolved: 2 });
  const won = revealIds(prev)[0]!;
  const judge = (next as Live).round!.judgeId;
  const doc = (winnerCardId: string) => roundDoc(2, { winnerCardId, winnerId: pid(0) });

  test("resolved rises with a leaver in the same view: departure, then the lift and the one rising seat's tick; the fall never ticks", () => {
    expect(judge).toBe(pid(1));
    expect(played).not.toContain(1);
    // The leaver's card is the one that leaves the reveal; the winner is seat 0's card.
    expect(revealIds(prev)).toHaveLength(3);
    expect(revealIds(next)).toEqual([revealIds(prev)[0]!, revealIds(prev)[1]!]);
    const plan = planMotion(prev, next, doc(won));
    expect(plan.map((s) => s.step)).toEqual(["departure", "result"]);
    expect(all(plan)).toEqual([
      { kind: "departFade", id: pid(3), delay: 0, duration: 250, easing: "ease-out" },
      { kind: "dissolve", delay: 0, duration: 250, easing: "ease-out" },
      { kind: "winnerLift", submissionId: won, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    // #226: every mid-game round result names its owner and plays the coloured sparkle burst, not only FINISHED.
    expect(kinds(plan)).toContain("winnerOwner");
    expect(kinds(plan)).toContain("winnerBurst");
    // Seat 3 fell from 3 to 0 (its points left with it): a fall is never a win and never ticks.
    expect(all(plan).some((m) => m.kind === "scoreTick" && (m as { id: string }).id === pid(3))).toBe(false);
    expect(all(plan).some((m) => m.kind === "scoreTick" && (m as { id: string }).id === judge)).toBe(false);
  });
  test("no round doc yet: the lift is skipped and the tick still plays", () => {
    expect(all(planMotion(prev, next)).filter((m) => m.kind === "scoreTick")).toEqual([{ kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" }]);
  });
  test("lateResultMotion carries the full deferred mid-game result step (lift, owner, burst and the rising seat's tick) when the doc arrives after the view", () => {
    const plan = lateResultMotion(prev, next, doc(won));
    expect(plan.map((s) => s.step)).toEqual(["result"]);
    expect(all(plan)).toEqual([
      { kind: "winnerLift", submissionId: won, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    expect(stepMs(plan[0]!)).toBe(750);
  });
  test("lateResultMotion is empty without a doc, a resolved rise or a live previous view; an unmatched winner still carries the tick", () => {
    expect(lateResultMotion(prev, next, null)).toEqual([]);
    expect(lateResultMotion(prev, prev, doc(won))).toEqual([]);
    expect(lateResultMotion(prev, next, doc("c_zzzzzzzzzz"))).toEqual([
      { step: "result", motions: [{ kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" }] },
    ]);
    expect(lateResultMotion(null, next, doc(won))).toEqual([]);
  });
  test("a winner card that was not in the previous view's reveal is no lift, and no previous view is no plan", () => {
    expect(kinds(planMotion(prev, next, doc("c_zzzzzzzzzz")))).not.toContain("winnerLift");
    expect(kinds(planMotion(prev, next, doc("c_zzzzzzzzzz")))).not.toContain("winnerOwner");
    expect(kinds(planMotion(prev, next, doc("c_zzzzzzzzzz")))).not.toContain("winnerBurst");
    expect(planMotion(null, next, doc(won))).toEqual([]);
    expect(planMotion(prev, prev, doc(won))).toEqual([]);
  });
  // Cross-step review 7691460151: a coalesced view can carry result + green + deal + pool, the composition 6.7/6.8 added.
  test("the 2650 ms composition through planMotion: result, green, seven deals and eight arrivals compress to exactly 1800", () => {
    const before0 = view({ ...SUBMITTING, n: 10, played: [0] }, { hand: 0, resolved: 1, round: green("c_green00001", 1) });
    // A mixed cache can carry a judged round's reveal with an empty submittedBy; the pool diff then sees all eight ids as new.
    const before = { ...before0, round: { ...(before0 as Live).round!, submittedBy: [], reveal: [{ submissionId: "c_won0000001", text: "won", pitch: null }] } } as GameViewLoose;
    const after = view({ ...SUBMITTING, n: 10, played: [0, 2, 3, 4, 5, 6, 7, 8, 9], scores: { 0: 3 } }, { hand: 7, resolved: 2, round: green("c_green00002", 2) });
    const doc = roundDoc(2, { winnerCardId: "c_won0000001", plays: [{ playerId: pid(0), cardId: "c_won0000001", text: "won", pitch: null }] });
    const plan = planMotion(before, after, doc);
    expect(plan.map((s) => s.step)).toEqual(["result", "green", "deal", "pool"]);
    expect(planMs(plan)).toBe(750 + 400 + 720 + 780);
    const capped = capPlan(plan);
    expect(planMs(capped)).toBeCloseTo(CAP_MS, 9);
    const k = CAP_MS / 2650;
    expect(capped[0]!.motions.find((m) => m.kind === "winnerLift")!.duration).toBeCloseTo(500 * k, 9);
    expect(capped[3]!.motions.at(-1)!.delay).toBeCloseTo(480 * k, 9);
  });
  test("the 1800 ms cap through planMotion: result plus green flip plus seven deals is 1870 ms and compresses to exactly 1800", () => {
    const before = view({ ...SUBMITTING, played: [0] }, { resolved: 1, round: green("c_green00001", 1), hand: 0 });
    const after = view({ ...SUBMITTING, played: [0], scores: { 1: 2 } }, { resolved: 2, round: green("c_green00002", 2), hand: 7 });
    const plan = planMotion(before, after);
    expect(plan.map((s) => s.step)).toEqual(["result", "green", "deal"]);
    expect(planMs(plan)).toBe(750 + 400 + 720);
    const capped = capPlan(plan);
    expect(planMs(capped)).toBeCloseTo(CAP_MS, 9);
    expect(capped.map((s) => s.step)).toEqual(plan.map((s) => s.step));
  });
});

describe("departure and dissolve (V6)", () => {
  // Review 4908998437: a withdrawal means the seat played this round, not that its card is still in the pool, so the dissolve
  // needs the pool to shrink; the diff cannot single out the card without a pairing, so one in-place dissolve plays per view.
  test("a departed seat always fades; the dissolve needs its withdrawal and a pool that shrank in the same view", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3] });
    const shrunk = view({ ...JUDGING, played: [0, 2, 3], departed: [3], revealOrder: [0, 1] });
    const plan = planMotion(before, shrunk);
    expect(plan.map((s) => s.step)).toEqual(["departure"]);
    expect(all(plan)).toEqual([
      { kind: "departFade", id: pid(3), delay: 0, duration: 250, easing: "ease-out" },
      { kind: "dissolve", delay: 0, duration: 250, easing: "ease-out" },
    ]);
    // The phantom (the card went out through removeCard earlier): withdrawn, but neither list shrank.
    expect(all(planMotion(view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0], departed: [3] }))).map((m) => m.kind)).toEqual(["departFade"]);
    // No withdrawal, no dissolve; a seat already gone does not fade again.
    expect(all(planMotion(before, view({ ...JUDGING, played: [0, 2, 3], departed: [4], revealOrder: [0, 1] }))).map((m) => m.kind)).toEqual(["departFade"]);
    expect(planMotion(shrunk, shrunk)).toEqual([]);
  });
  test("two leavers in one view get two fades and exactly one dissolve", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3] });
    const after = view({ ...JUDGING, played: [0, 2, 3], departed: [3, 4], withdrawn: [3, 4], revealOrder: [0, 1] });
    const kindsNow = kinds(planMotion(before, after));
    expect(kindsNow.filter((k) => k === "departFade")).toHaveLength(2);
    expect(kindsNow.filter((k) => k === "dissolve")).toHaveLength(1);
  });
  test("the step order is departure, scene, result, green, deal, pool, reveal (no fold)", () => {
    expect(STEP_ORDER).toEqual(["departure", "scene", "result", "green", "deal", "pool", "reveal"]);
    expect(STEP_ORDER).not.toContain("fold");
    const before = view({ ...JUDGING, played: [0] });
    const after = view({ ...SUBMITTING, played: [0, 1, 3], departed: [4] });
    expect(planMotion(before, after).map((s) => s.step)).toEqual(["departure", "scene", "pool"]);
  });
});

// V2 (#165; LLD 7 section 7.1a, Scenes pause): the table dims by opacity only, in the scene step, with no layout motion.
describe("pause dim (V2)", () => {
  const paused = (on: boolean) => view({ ...SUBMITTING, paused: on });
  test("pausing and resuming each play one 250 ms dim in the scene step, and nothing else", () => {
    const dim: Motion = { kind: "dim", on: true, delay: 0, duration: 250, easing: "ease-out" };
    const onPlan = planMotion(view({ ...SUBMITTING }), paused(true));
    expect(onPlan.map((s) => s.step)).toEqual(["scene"]);
    expect(all(onPlan)).toEqual([dim]);
    expect(all(planMotion(paused(true), view({ ...SUBMITTING })))).toEqual([{ ...dim, on: false }]);
    // No fade, glide, seat or card motion plays with the dim.
    expect(kinds(onPlan)).toEqual(["dim"]);
    expect(all(planMotion(paused(true), paused(true)))).toEqual([]);
  });
  test("a pause that accompanies a departure plays the departure step first, then the dim", () => {
    const plan = planMotion(view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0], departed: [3], paused: true }));
    expect(plan.map((s) => s.step)).toEqual(["departure", "scene"]);
    expect(kinds(plan)).toEqual(["departFade", "dim"]);
  });
});

// V4 (#165; LLD 7 section 7.1a, Slots): a joiner at the 10-seat limit takes the displaced holder's slot and fades in; no glide.
describe("displacement at ten seats (V4)", () => {
  const ten = (n: number, departed: number[] = []) => view({ ...PLAYING, n, departed });
  const joined = (before: GameViewLoose, id: string, joinOrder: number): GameViewLoose => {
    const live = before as Live;
    return { ...live, players: [...live.players, { ...live.players[0]!, id, joinOrder, isHost: false, status: "active", departure: null }] };
  };
  test("the eleventh entry keeps N and fades in once, with no glide", () => {
    const before = ten(10, [4]);
    const after = joined(before, pid(10), 10);
    expect(assignSlots((before as Live).players).n).toBe(10);
    expect(assignSlots((after as Live).players).n).toBe(10);
    const plan = planMotion(before, after);
    expect(plan.map((s) => s.step)).toEqual(["scene"]);
    expect(all(plan)).toEqual([{ kind: "seatFade", id: pid(10), delay: 0, duration: 250, easing: "ease-out" }]);
    expect(kinds(plan)).not.toContain("glide");
  });
  test("a join that raises N still glides its existing seats and fades no one (ruling 9)", () => {
    const plan = planMotion(view({ ...PLAYING, n: 5 }), view({ ...PLAYING, n: 6 }));
    expect(kinds(plan)).toEqual(Array(5).fill("glide"));
  });
});

// V3, V6 (#192; LLD 7 section 7.1a, Scenes over and result): FINISHED from PLAYING with a resolving round plays one 750 ms
// result step (lift, owner, burst, tick) with no fold and no scene fade; ENDED, first/cached and later/re-delivered over
// views and FINISHED -> ENDED play nothing.
describe("the final result motion (V3, V6)", () => {
  const winning = (phase: "FINISHED" | "ENDED", resolved: number) => view({ n: 5, phase }, { resolved });
  const doc = (winnerCardId: string) => roundDoc(2, { winnerCardId, winnerId: pid(0) });
  test("FINISHED from PLAYING with a resolving round emits lift, owner, burst and tick in one 750 ms result step, no fold/fade", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3], scores: { 0: 0, 3: 3 } }, { resolved: 1 });
    const after = { ...(winning("FINISHED", 2) as Live), players: (before as Live).players.map((p) => (p.id === pid(0) ? { ...p, score: 1 } : p)) };
    const won = revealIds(before)[0]!;
    const plan = planMotion(before, after, roundDoc(2, { winnerCardId: won, winnerId: pid(0) }));
    expect(plan.map((s) => s.step)).toEqual(["result"]);
    expect(plan[0]!.step).toBe("result");
    expect(stepMs(plan[0]!)).toBe(750);
    expect(planMs(plan)).toBe(750);
    expect(all(plan)).toEqual([
      { kind: "winnerLift", submissionId: won, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    expect(kinds(plan)).not.toContain("fold");
    expect(kinds(plan)).not.toContain("fade");
    expect(planMs(capPlan(plan))).toBeLessThanOrEqual(CAP_MS);
    // Plan tokens carry ids, timing and kinds only: never names or card text.
    expect(JSON.stringify(plan)).not.toContain("Name");
    expect(JSON.stringify(plan)).not.toContain("Winning");
    expect(JSON.stringify(plan)).not.toContain("Green");
    expect(JSON.stringify(plan)).not.toContain(HAND_MARKER);
  });
  test("without the round doc the FINISHED result still ticks but skips lift, owner and burst", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3], scores: { 0: 0, 3: 3 } }, { resolved: 1 });
    const after = { ...(winning("FINISHED", 2) as Live), players: (before as Live).players.map((p) => (p.id === pid(0) ? { ...p, score: 1 } : p)) };
    expect(all(planMotion(before, after))).toEqual([{ kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" }]);
  });
  test("lateResultMotion on FINISHED carries the full result step (lift, owner, burst and tick) once the doc arrives", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3], scores: { 0: 0, 3: 3 } }, { resolved: 1 });
    const after = { ...(winning("FINISHED", 2) as Live), players: (before as Live).players.map((p) => (p.id === pid(0) ? { ...p, score: 1 } : p)) };
    const won = revealIds(before)[0]!;
    const plan = lateResultMotion(before, after, roundDoc(2, { winnerCardId: won, winnerId: pid(0) }));
    expect(plan.map((s) => s.step)).toEqual(["result"]);
    expect(all(plan)).toEqual([
      { kind: "winnerLift", submissionId: won, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
  });
  test("a winner card not in the previous reveal gets no lift, owner or burst; the tick still plays", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3] }, { resolved: 1 });
    const after = winning("FINISHED", 2);
    const plan = planMotion(before, after, doc("c_zzzzzzzzzz"));
    expect(kinds(plan)).not.toContain("winnerLift");
    expect(kinds(plan)).not.toContain("winnerOwner");
    expect(kinds(plan)).not.toContain("winnerBurst");
  });
  test("a FINISHED view whose resolved did not rise plans nothing", () => {
    expect(planMotion(view({ ...SUBMITTING }), winning("FINISHED", 1))).toEqual([]);
  });
  test("ENDED has no result motions, even when resolved rose and a doc exists", () => {
    const before = view({ ...JUDGING, played: [0, 2, 3], scores: { 3: 3 } }, { resolved: 1 });
    const after = winning("ENDED", 2);
    const plan = planMotion(before, after, roundDoc(2, { winnerCardId: revealIds(before)[0]! }));
    expect(plan).toEqual([]);
    expect(kinds(plan)).not.toContain("fold");
    expect(kinds(plan)).not.toContain("fade");
  });
  test("a first/cached over view is the baseline: no plan even with resolved or a doc", () => {
    expect(planMotion(null, winning("FINISHED", 3), roundDoc(3))).toEqual([]);
    expect(planMotion(null, winning("ENDED", 2), roundDoc(2))).toEqual([]);
  });
  test("a distinct later/re-delivered view of the same over phase plans nothing", () => {
    const finished = winning("FINISHED", 3);
    const again = { ...(finished as Live), version: 10 } as Live;
    expect(planMotion(finished, again)).toEqual([]);
    expect(planMotion(winning("ENDED", 2), { ...(winning("ENDED", 2) as Live), version: 11 } as Live)).toEqual([]);
  });
  test("FINISHED to ENDED plans nothing: no result, no fade, no fold", () => {
    const finished = { ...(winning("FINISHED", 3) as Live), players: (winning("FINISHED", 3) as Live).players.map((p) => (p.id === pid(0) ? { ...p, score: 2 } : p)) };
    const ended = { ...(finished as Live), phase: "ENDED", resolved: 4, version: 10, winnerId: null } as Live;
    expect(planMotion(finished, ended, roundDoc(4, { winnerCardId: revealIds(finished)[0] ?? "c_zzzzzzzzzz" }))).toEqual([]);
  });
  test("a later over view plays no lift and no card motion, even when resolved rises", () => {
    const base = view({ ...JUDGING, played: [0, 2, 3] }, { resolved: 3 }) as Live;
    const before = { ...base, phase: "FINISHED" } as Live;
    const after = {
      ...base, phase: "FINISHED", resolved: 4,
      players: base.players.map((p) => (p.id === pid(0) ? { ...p, score: p.score + 1 } : p)),
      round: { ...base.round!, submittedBy: [pid(0), pid(1), pid(2), pid(3)], reveal: [...base.round!.reveal!, { submissionId: "c_0000000new", text: "a new card", pitch: null }] },
    } as Live;
    const plan = planMotion(before, after, roundDoc(4, { winnerCardId: revealIds(before)[0]! }));
    expect(kinds(plan)).toEqual([]);
    expect(kinds(plan)).not.toContain("poolArrive");
    expect(kinds(plan)).not.toContain("revealFlip");
    expect(kinds(plan)).not.toContain("winnerLift");
    expect(kinds(plan)).not.toContain("winnerOwner");
    expect(kinds(plan)).not.toContain("winnerBurst");
  });
});


describe("pool anonymity in the plan (V7)", () => {
  // Review 4908998781: the check is derived from the plan (pool slots) and the views (reveal order), not from the fixture's
  // permutation, and a planted reveal order equal to the arrival order must fail it.
  test("no seat's pool slot is its card's reveal slot, derived from the plans; a planted arrival-equals-reveal order fails", () => {
    const played = [0, 2, 3];
    const plan = planMotion(view({ ...SUBMITTING, played: [] }), view({ ...SUBMITTING, played }));
    const arrival = all(plan).filter((m) => m.kind === "poolArrive");
    // #181: one poolArrive per arrival is still the only play motion; the avatar toss rides it, no separate token.
    expect(all(plan).map((m) => m.kind)).toEqual(Array(played.length).fill("poolArrive"));
    expect(kinds(plan)).not.toContain("toss");
    const slots = new Map(arrival.map((m) => [(m as { id: string }).id, (m as { index: number }).index]));
    expect([...slots]).toEqual([[pid(0), 0], [pid(2), 1], [pid(3), 2]]);
    // The card that arrives in pool slot k is reveal[k] of an identity-order view; its place in any reveal is indexOf.
    const identity = revealIds(view({ ...JUDGING, played, revealOrder: [0, 1, 2] }));
    const permuted = revealIds(view({ ...JUDGING, played, revealOrder: [2, 0, 1] }));
    const correlated = (reveal: string[]) => played.filter((seat, k) => reveal.indexOf(identity[k]!) === slots.get(pid(seat)));
    expect(correlated(permuted)).toEqual([]);
    expect(correlated(identity)).toEqual(played); // the planted control: the same order must fail
    // The flips the plan makes are keyed by submissionId in reveal order, never by an arrival slot.
    const judged = view({ ...JUDGING, played, revealOrder: [2, 0, 1] });
    const flips = all(planMotion(view({ ...SUBMITTING, played }), judged)).filter((m) => m.kind === "revealFlip");
    expect(flips.map((m) => (m as { submissionId: string }).submissionId)).toEqual(permuted);
    expect(flips.map((m) => (m as { index: number }).index)).toEqual([0, 1, 2]);
    expect([...new Set(flips.flatMap((m) => Object.keys(m)))].sort()).toEqual(["delay", "duration", "easing", "index", "kind", "submissionId"]);
    expect([...new Set(arrival.flatMap((m) => Object.keys(m)))].sort()).toEqual(["delay", "duration", "easing", "id", "index", "kind"]);
    // A token never carries both a seat and a card, and the check itself has a planted control.
    const pairs = (motions: Array<Record<string, unknown>>) => motions.filter((m) => "id" in m && "submissionId" in m);
    expect(pairs(all(planMotion(view({ ...SUBMITTING, played: [] }), judged)) as never)).toEqual([]);
    expect(pairs([{ id: pid(0), submissionId: "c_s0" }])).toHaveLength(1);
    expect(JSON.stringify([...arrival, ...flips])).not.toContain("Name");
  });
});

// MO8: a recording Proxy over both views; the plan may read only the whitelist (plus you.hand ids and you.playerId).
type Reads = Set<string>;
function recorded<T extends object>(value: T, reads: Reads, path = ""): T {
  return new Proxy(value, {
    get(target, key, receiver) {
      const got = Reflect.get(target, key, receiver);
      if (typeof key !== "string" || !Object.hasOwn(target, key) || typeof got === "function") return got;
      const here = `${path}${Array.isArray(target) ? "[]" : `.${key}`}`;
      reads.add(here);
      return typeof got === "object" && got !== null ? recorded(got, reads, here) : got;
    },
  });
}
const WHITELIST = new Set([
  ".kind", ".audience", ".phase", ".round", ".round.number", ".round.phase", ".round.green", ".round.green.id",
  ".round.submittedBy", ".round.submittedBy[]", ".round.reveal", ".round.reveal[]", ".round.reveal[].submissionId",
  ".players", ".players[]", ".players[].id", ".players[].joinOrder", ".players[].status", ".players[].departure", ".players[].departure.round",
  ".players[].departure.withdrawn", ".players[].progress", ".players[].progress.saved", ".players[].progress.saved.red", ".players[].progress.target", ".players[].progress.target.red",
  ".players[].score", ".players[].talk", ".resolved", ".paused",
  ".you", ".you.hand", ".you.hand[]", ".you.hand[].id", ".you.playerId",
]);
describe("reads only the whitelist (MO8)", () => {
  test("a recording proxy over both views sees only whitelist paths, across the scenario views", () => {
    const reads: Reads = new Set();
    const judging = view({ ...JUDGING, played: [0, 1, 3] });
    const pairs: Array<[GameViewLoose, GameViewLoose]> = [
      [view({ ...PLAYING, viewerSubmitted: true }, { round: green("c_green00001", 1) }), view(PLAYING, { hand: 7, round: green("c_green00002", 2) })],
      [view({ n: 4, phase: "WRITING", saved: { 1: 1 } }), view({ n: 5, phase: "WRITING", saved: { 1: 4 } })],
      [view({ n: 3, phase: "LOBBY" }), view({ n: 4, phase: "LOBBY" })],
      [view(PLAYING), view({ ...PLAYING, roundPhase: "JUDGING" })],
      [view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0, 1, 3], departed: [4] })],
      [judging, view({ ...JUDGING, played: [0, 1, 3], scores: { 1: 2 } }, { resolved: 2 })],
      [view({ n: 4, phase: "WRITING" }), view({ n: 4, phase: "WRITING", talk: { 1: "Nice" } })],
      [judging, view({ n: 5, phase: "FINISHED" }, { resolved: 2 })],
    ];
    for (const [a, b] of pairs) planMotion(recorded(a, reads), recorded(b, reads), roundDoc(2, { winnerCardId: revealIds(judging)[0]!, winnerId: pid(0) }));
    expect([...reads].filter((p) => !WHITELIST.has(p))).toEqual([]);
    expect(reads.has(".you.hand[].id")).toBe(true);
    expect(reads.has(".round.green.id")).toBe(true);
    expect(reads.has(".round.reveal[].submissionId")).toBe(true);
    expect(reads.has(".players[].talk")).toBe(true);
    expect(reads.has(".winnerId")).toBe(false);
  });
  test("negative control: a planted read of round.green.text is recorded as not whitelisted, and a reveal card's text never reads", () => {
    const reads: Reads = new Set();
    const v = recorded(view(PLAYING) as Live, reads);
    void v.round!.green!.text;
    expect([...reads].filter((p) => !WHITELIST.has(p))).toEqual([".round.green.text"]);
    const revealReads: Reads = new Set();
    const j = recorded(view({ ...JUDGING, played: [0, 1] }) as Live, revealReads);
    void j.round!.reveal!.map((c) => c.text);
    expect([...revealReads].filter((p) => !WHITELIST.has(p))).toEqual([".round.reveal[].text"]);
    // #168: the talk field is whitelisted and a planted private field beside it still fails.
    const talkReads: Reads = new Set();
    const t = recorded(view({ ...PLAYING, talk: { 1: "Nice" } }) as Live, talkReads);
    void t.players.map((p) => p.talk);
    expect([...talkReads].filter((p) => !WHITELIST.has(p))).toEqual([]);
    const handReads: Reads = new Set();
    const h = recorded(view(PLAYING) as Live, handReads);
    void h.players[0]!.name;
    expect([...handReads].filter((p) => !WHITELIST.has(p))).toEqual([".players[].name"]);
  });
});
