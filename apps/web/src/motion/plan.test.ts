import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { GameViewLoose } from "@dc/contracts";
import { HAND_MARKER, pid, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import { assignSlots } from "../table/slots";
import { capPlan, CAP_MS, planMotion, planMs, stepMs, type Motion, type Plan } from "./plan";

// MO1 to MO8, MO10 (LLD 7 section 7.1a, Transitions and Timing; #163): the plan is a pure function of two views.
type Live = Extract<GameViewLoose, { kind: "live" }>;
type Patch = { phase?: string; round?: Partial<NonNullable<Live["round"]>> | null; hand?: number; players?: Live["players"]; paused?: boolean };
const view = (o: TableViewOptions, patch: Patch = {}): GameViewLoose => {
  const base = tableViewOf(o) as Live;
  const next = { ...base, ...(patch.phase !== undefined && { phase: patch.phase }), ...(patch.players !== undefined && { players: patch.players }) } as Live;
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
    expect(all(planMotion(view(PLAYING), view({ ...PLAYING, roundPhase: "JUDGING" })))).toEqual([fade]);
    expect(all(planMotion(view({ n: 5, phase: "LOBBY" }), view({ n: 5, phase: "WRITING" })))).toEqual([fade]);
    // both the scene and the round phase change here (and the round starts), still one fade
    expect(all(planMotion(view({ n: 5, phase: "WRITING" }), view(PLAYING))).filter((m) => m.kind === "fade")).toEqual([fade]);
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
    expect(planMotion(view(PLAYING), view({ ...PLAYING, departed: [3] }))).toEqual([]);
    const before = view({ ...PLAYING, n: 10, departed: [4] });
    const after = view({ ...PLAYING, n: 10, departed: [4] }, { players: [...(before as Live).players, { ...(before as Live).players[0]!, id: pid(10), joinOrder: 10, isHost: false, status: "writing", departure: null }] });
    expect(assignSlots((after as Live).players).n).toBe(assignSlots((before as Live).players).n);
    expect(kinds(planMotion(before, after))).not.toContain("glide");
  });
});

describe("steps and the cap (MO6, MO7)", () => {
  const m = (delay: number, duration: number): Motion => ({ kind: "deal", cardId: "c", index: 0, delay, duration, easing: "ease-out" });
  const result: Motion = { kind: "result", delay: 0, duration: 750, easing: "ease-out" };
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
  ".players", ".players[]", ".players[].id", ".players[].joinOrder", ".players[].status", ".players[].departure", ".players[].departure.round",
  ".players[].progress", ".players[].progress.saved", ".players[].progress.saved.red", ".players[].progress.target", ".players[].progress.target.red",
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
    ];
    for (const [a, b] of pairs) planMotion(recorded(a, reads), recorded(b, reads));
    expect([...reads].filter((p) => !WHITELIST.has(p))).toEqual([]);
    expect(reads.has(".you.hand[].id")).toBe(true);
    expect(reads.has(".round.green.id")).toBe(true);
  });
  test("negative control: a planted read of round.green.text is recorded as not whitelisted", () => {
    const reads: Reads = new Set();
    const v = recorded(view(PLAYING) as Live, reads);
    void v.round!.green!.text;
    expect([...reads].filter((p) => !WHITELIST.has(p))).toEqual([".round.green.text"]);
  });
});
