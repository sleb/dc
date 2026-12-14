import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { GameViewLoose } from "@dc/contracts";
import { roundDoc } from "../../test/fixtures";
import { HAND_MARKER, pid, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import { assignSlots } from "../table/slots";
import { capPlan, CAP_MS, planMotion, planMs, stepMs, STEP_ORDER, type Motion, type Plan } from "./plan";

// MO1 to MO8, MO10, MO17 to MO22 (LLD 7 section 7.1a, Transitions and Timing; #163, #164): the plan is a pure function of two views.
type Live = Extract<GameViewLoose, { kind: "live" }>;
type Patch = { phase?: string; round?: Partial<NonNullable<Live["round"]>> | null; hand?: number; players?: Live["players"]; paused?: boolean; resolved?: number };
const view = (o: TableViewOptions, patch: Patch = {}): GameViewLoose => {
  const base = tableViewOf(o) as Live;
  const next = { ...base, ...(patch.phase !== undefined && { phase: patch.phase }), ...(patch.players !== undefined && { players: patch.players }), ...(patch.resolved !== undefined && { resolved: patch.resolved }) } as Live;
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
  test("a departure and a displacement never glide, a mid-game leaver does not fade", () => {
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
  const prev = view({ ...JUDGING, played: [0, 1, 3] });
  const won = revealIds(prev)[1]!;
  const next = view({ ...JUDGING, played: [0, 1, 3], scores: { 1: 2, 3: 0 } }, { resolved: 2 });
  const doc = (winnerCardId: string) => roundDoc(2, { winnerCardId, winnerId: pid(1) });

  test("resolved rises: the winning card lifts for 500 ms, then the one seat whose score rose ticks for 250 ms; a fall never ticks", () => {
    const plan = planMotion(prev, next, doc(won));
    expect(plan.map((s) => s.step)).toEqual(["result"]);
    expect(all(plan)).toEqual([
      { kind: "winnerLift", submissionId: won, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "scoreTick", id: pid(1), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    // Seat 3 fell from 3 to 0 (a leaver's points leave with them): its fall is not a win.
    expect(all(plan).some((m) => m.kind === "scoreTick" && (m as { id: string }).id === pid(3))).toBe(false);
  });
  test("no round doc yet: the lift is skipped and the tick still plays", () => {
    expect(all(planMotion(prev, next))).toEqual([{ kind: "scoreTick", id: pid(1), delay: 500, duration: 250, easing: "ease-out" }]);
  });
  test("a winner card that was not in the previous view's reveal is no lift, and no previous view is no plan", () => {
    expect(kinds(planMotion(prev, next, doc("c_zzzzzzzzzz")))).not.toContain("winnerLift");
    expect(planMotion(null, next, doc(won))).toEqual([]);
    expect(planMotion(prev, prev, doc(won))).toEqual([]);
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
  test("a newly departed seat fades and, when its card is withdrawn, one dissolve plays in place; both in the departure step", () => {
    const plan = planMotion(view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0], departed: [3] }));
    expect(plan.map((s) => s.step)).toEqual(["departure"]);
    expect(all(plan)).toEqual([
      { kind: "departFade", id: pid(3), delay: 0, duration: 250, easing: "ease-out" },
      { kind: "dissolve", delay: 0, duration: 250, easing: "ease-out" },
    ]);
    // Without the withdrawal there is no dissolve, and a seat already gone does not fade again.
    expect(all(planMotion(view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0], departed: [4] }))).map((m) => m.kind)).toEqual(["departFade"]);
    expect(planMotion(view({ ...SUBMITTING, played: [0], departed: [3] }), view({ ...SUBMITTING, played: [0], departed: [3] }))).toEqual([]);
  });
  test("the step order is departure, scene, result, green, deal, pool, reveal", () => {
    expect(STEP_ORDER).toEqual(["departure", "scene", "result", "green", "deal", "pool", "reveal"]);
    const before = view({ ...JUDGING, played: [0] });
    const after = view({ ...SUBMITTING, played: [0, 1, 3], departed: [4] });
    expect(planMotion(before, after).map((s) => s.step)).toEqual(["departure", "scene", "pool"]);
  });
});

describe("pool anonymity in the plan (V7)", () => {
  test("arrival order is joinOrder and reveal order is independent: no seat's pool slot is its reveal slot", () => {
    const played = [0, 1, 3];
    const submitted = view({ ...SUBMITTING, played });
    const arrival = all(planMotion(view({ ...SUBMITTING, played: [] }), submitted)).filter((m) => m.kind === "poolArrive");
    expect(arrival.map((m) => [(m as { id: string }).id, (m as { index: number }).index])).toEqual([[pid(0), 0], [pid(1), 1], [pid(3), 2]]);
    const order = [2, 0, 1];
    const judged = view({ ...JUDGING, played, revealOrder: order });
    const reveal = revealIds(judged);
    const flips = all(planMotion(submitted, judged)).filter((m) => m.kind === "revealFlip");
    expect(flips.map((m) => (m as { submissionId: string }).submissionId)).toEqual(reveal);
    // A card's arrival slot is its submitted index; its reveal slot is order.indexOf(k). The permutation is a derangement,
    // so no seat's card is revealed in the slot it flew into, and the reveal slots are all distinct.
    const revealSlot = new Map(reveal.map((id, i) => [id, i]));
    for (const k of [0, 1, 2]) {
      const cardThere = reveal[order.indexOf(k)]!;
      expect(revealSlot.get(cardThere)).toBe(order.indexOf(k));
      expect(revealSlot.get(cardThere)).not.toBe(k);
    }
    expect(new Set(reveal.map((id) => revealSlot.get(id))).size).toBe(3);
    // A reveal token names its card and its reveal position only: no seat, name or slot.
    expect([...new Set(flips.flatMap((m) => Object.keys(m)))].sort()).toEqual(["delay", "duration", "easing", "index", "kind", "submissionId"]);
    expect([...new Set(arrival.flatMap((m) => Object.keys(m)))].sort()).toEqual(["delay", "duration", "easing", "id", "index", "kind"]);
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
  ".players[].score", ".resolved",
  ".you", ".you.hand", ".you.hand[]", ".you.hand[].id", ".you.playerId",
]);
describe("reads only the whitelist (MO8)", () => {
  test("a recording proxy over both views sees only whitelist paths, across the scenario views", () => {
    const reads: Reads = new Set();
    const pairs: Array<[GameViewLoose, GameViewLoose]> = [
      [view({ ...PLAYING, viewerSubmitted: true }, { round: green("c_green00001", 1) }), view(PLAYING, { hand: 7, round: green("c_green00002", 2) })],
      [view({ n: 4, phase: "WRITING", saved: { 1: 1 } }), view({ n: 5, phase: "WRITING", saved: { 1: 4 } })],
      [view({ n: 3, phase: "LOBBY" }), view({ n: 4, phase: "LOBBY" })],
      [view(PLAYING), view({ ...PLAYING, roundPhase: "JUDGING" })],
      [view({ ...SUBMITTING, played: [0] }), view({ ...SUBMITTING, played: [0, 1, 3], departed: [4] })],
      [view({ ...JUDGING, played: [0, 1, 3] }), view({ ...JUDGING, played: [0, 1, 3], scores: { 1: 2 } }, { resolved: 2 })],
    ];
    for (const [a, b] of pairs) planMotion(recorded(a, reads), recorded(b, reads), roundDoc(2, { winnerCardId: revealIds(pairs[5]![0]!)[0]! }));
    expect([...reads].filter((p) => !WHITELIST.has(p))).toEqual([]);
    expect(reads.has(".you.hand[].id")).toBe(true);
    expect(reads.has(".round.green.id")).toBe(true);
    expect(reads.has(".round.reveal[].submissionId")).toBe(true);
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
  });
});
