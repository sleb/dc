import { describe, expect, test } from "bun:test";
import { pid, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
import { roundDoc } from "../../test/fixtures";
import type { GameViewLoose } from "@dc/contracts";
import { createMotionQueue, isBaseline, type Offer } from "./queue";
import type { Plan } from "./plan";

// MO11, MO12 (LLD 7 section 7.1a, Timing): the queue's key is (view.version, viewsRev); one plan at a time, no backlog.
const base = (o: Partial<TableViewOptions> = {}): GameViewLoose => tableViewOf({ n: 5, phase: "WRITING", ...o });
const at = (view: GameViewLoose, version: number): GameViewLoose => ({ ...view, version }) as GameViewLoose;
const written = (saved: number, version: number) => at(base({ saved: { 1: saved } }), version);
const live = (view: GameViewLoose | null, viewsRev = 1, extra: Partial<Offer> = {}): Offer => ({ view, viewsRev, confirmed: true, conn: "live", ...extra });

function harness() {
  const log: Array<{ plan: Plan; finished: boolean }> = [];
  const queue = createMotionQueue((plan) => {
    const entry = { plan, finished: false };
    log.push(entry);
    return { finish: () => void (entry.finished = true) };
  });
  return { queue, log };
}

describe("motion queue (MO11)", () => {
  test("the first view plays nothing, and it becomes the previous view", () => {
    const { queue, log } = harness();
    expect(queue.offer(live(written(1, 5)))).toEqual([]);
    expect(log).toHaveLength(0);
    const plan = queue.offer(live(written(4, 6), 1));
    expect(plan[0]!.motions[0]).toMatchObject({ kind: "meter" });
    expect(log).toHaveLength(1);
  });
  test("a newer pair finishes the current plan, then plays; no backlog", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5)));
    queue.offer(live(written(2, 6)));
    queue.offer(live(written(3, 7)));
    expect(log.map((e) => e.finished)).toEqual([true, false]);
    expect(log).toHaveLength(2);
  });
  test("a lower pair is dropped; an equal pair plays nothing and does not finish the current plan", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5)));
    queue.offer(live(written(2, 6)));
    expect(queue.offer(live(written(9, 5)))).toEqual([]);
    expect(queue.offer(live(written(9, 6)))).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]!.finished).toBe(false);
    // the dropped views did not replace the previous view: the next diff is against version 6
    const plan = queue.offer(live(written(3, 7)));
    expect(plan[0]!.motions[0]).toMatchObject({ kind: "meter", from: 0.2 });
  });
  test("a higher viewsRev at the same version with nothing changed is an empty plan", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5), 1));
    expect(queue.offer(live(written(1, 5), 2))).toEqual([]);
    expect(log).toHaveLength(0);
  });
  test("a null view offers nothing", () => {
    const { queue } = harness();
    expect(queue.offer(live(null))).toEqual([]);
  });
  test("finish() finishes the current plan and is safe to repeat", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5)));
    queue.offer(live(written(2, 6)));
    queue.finish();
    queue.finish();
    expect(log[0]!.finished).toBe(true);
  });
});

describe("baseline rule (MO12)", () => {
  const first = { view: null, viewsRev: 0, confirmed: false, conn: "connecting" as const };
  test("isBaseline: not confirmed, a saved copy, or the first view after confirmed turns true", () => {
    expect(isBaseline(null, live(base(), 1, { confirmed: false, conn: "saved" }))).toBe(true);
    expect(isBaseline(null, live(base(), 1, { confirmed: false }))).toBe(true);
    expect(isBaseline(null, live(base(), 1, { conn: "saved" }))).toBe(true);
    expect(isBaseline(live(base(), 1, { confirmed: false, conn: "saved" }), live(base(), 2))).toBe(true);
    expect(isBaseline(live(base(), 1), live(base(), 2))).toBe(false);
    expect(isBaseline(first, live(base(), 2))).toBe(true);
  });
  test("a cached Saved copy plays nothing, and the first server view after it plays nothing either", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5), 1, { confirmed: false, conn: "saved" }));
    expect(queue.offer(live(written(3, 6), 1, { conn: "live" }))).toEqual([]);
    expect(log).toHaveLength(0);
    // the next one plays against the baseline that was set silently
    expect(queue.offer(live(written(5, 7), 1)).length).toBe(1);
  });
  test("a baseline view finishes a running plan and still updates the previous view", () => {
    const { queue, log } = harness();
    queue.offer(live(written(1, 5)));
    queue.offer(live(written(2, 6)));
    queue.offer(live(written(6, 7), 1, { conn: "saved" }));
    expect(log[0]!.finished).toBe(true);
    expect(queue.offer(live(written(7, 8), 1))[0]!.motions[0]).toMatchObject({ from: 0.6, to: 0.7 });
  });

  test("an equal pair that confirms records it without playing, so the next real change plays", () => {
    const { queue, log } = harness();
    expect(queue.offer(live(written(1, 5), 1, { confirmed: false, conn: "saved" }))).toEqual([]);
    expect(queue.offer(live(written(1, 5), 1, { confirmed: true, conn: "live" }))).toEqual([]);
    expect(log).toHaveLength(0);
    expect(queue.offer(live(written(4, 6), 1)).length).toBe(1);
  });
});

// V2 (#165; LLD 7 section 7.1a, Scene pause): a pause finishes the running plan at once and plays only the dim; a resume plays
// the new view's plan.
describe("the pause through the queue (V2)", () => {
  test("a pause finishes the running plan, plays the dim, and a resumed view plays its own plan", () => {
    const { queue, log } = harness();
    const playing = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
    queue.offer(live(at(tableViewOf({ ...playing, played: [0] }), 5)));
    queue.offer(live(at(tableViewOf({ ...playing, played: [0, 1] }), 6)));
    const pause = queue.offer(live(at(tableViewOf({ ...playing, played: [0, 1], paused: true }), 7)));
    expect(log[0]!.finished).toBe(true);
    expect(pause.flatMap((s) => s.motions).map((m) => m.kind)).toEqual(["dim"]);
    const resumed = queue.offer(live(at(tableViewOf({ ...playing, played: [0, 1, 3] }), 8)));
    expect(resumed.flatMap((s) => s.motions).map((m) => m.kind)).toEqual(["dim", "poolArrive"]);
  });
});


// #198 review: after pickWinner the raised view arrives first and rounds/{resolved} arrives later as an equal-pair offer; the
// queue must emit the deferred result motions once for that same resolved rise.
describe("deferred result motions on late round doc (#198)", () => {
  type LiveView = Extract<GameViewLoose, { kind: "live" }>;
  const judging = (version: number) => at(tableViewOf({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3], viewerIndex: 2, scores: { 0: 0, 3: 3 } }), version);
  const nextMid = (version: number) => ({ ...at(tableViewOf({ n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", played: [], viewerIndex: 2, scores: { 0: 1, 3: 0 } }), version), resolved: 2 }) as GameViewLoose;
  const nextFinished = (version: number) => {
    const base = tableViewOf({ n: 5, phase: "FINISHED", viewerIndex: 2, scores: { 0: 1, 3: 0 } });
    return { ...at(base, version), resolved: 2 } as GameViewLoose;
  };
  const wonOf = (view: GameViewLoose) => (view as LiveView).round!.reveal![0]!;
  const docFor = (won: ReturnType<typeof wonOf>) =>
    roundDoc(2, { winnerCardId: won.submissionId, winnerId: pid(0), plays: [{ playerId: pid(0), cardId: won.submissionId, text: "Winning 2", pitch: null }] });

  test("raised view then doc: the equal-pair doc offer plays the full result step including the tick once", () => {
    const { queue, log } = harness();
    const prev = judging(5);
    const next = nextMid(6);
    const won = wonOf(prev);
    const doc = docFor(won);
    expect(queue.offer(live(prev))).toEqual([]);
    const first = queue.offer(live(next));
    expect(first.flatMap((s) => s.motions).map((m) => m.kind)).toContain("scoreTick");
    expect(first.flatMap((s) => s.motions).map((m) => m.kind)).not.toContain("winnerLift");
    expect(log).toHaveLength(1);
    const late = queue.offer(live(next, 1, { roundDoc: doc }));
    expect(late.map((s) => s.step)).toEqual(["result"]);
    expect(late.flatMap((s) => s.motions)).toEqual([
      { kind: "winnerLift", submissionId: won.submissionId, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won.submissionId, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    expect(log).toHaveLength(2);
    expect(log[0]!.finished, "the late plan finishes the running first plan").toBe(true);
    // The same doc offered again is an equal pair and does not replay the result step.
    expect(queue.offer(live(next, 1, { roundDoc: doc }))).toEqual([]);
    expect(log).toHaveLength(2);
  });

  test("FINISHED raised view then doc emits the full result step (lift, owner, burst and tick)", () => {
    const { queue, log } = harness();
    const prev = judging(5);
    const next = nextFinished(6);
    const won = wonOf(prev);
    const doc = docFor(won);
    queue.offer(live(prev));
    const first = queue.offer(live(next));
    expect(first.flatMap((s) => s.motions).map((m) => m.kind)).toEqual(["scoreTick"]);
    const late = queue.offer(live(next, 1, { roundDoc: doc }));
    expect(late.map((s) => s.step)).toEqual(["result"]);
    expect(late.flatMap((s) => s.motions)).toEqual([
      { kind: "winnerLift", submissionId: won.submissionId, delay: 0, duration: 500, easing: "ease-out" },
      { kind: "winnerOwner", delay: 250, duration: 250, easing: "ease-out" },
      { kind: "winnerBurst", submissionId: won.submissionId, delay: 0, duration: 300, easing: "ease-out" },
      { kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" },
    ]);
    expect(log).toHaveLength(2);
  });

  test("finish before the doc clears deferred so the doc offer plays no late result step; a later offer re-records it", () => {
    const { queue, log } = harness();
    const prev = judging(5);
    const next = nextMid(6);
    const doc = docFor(wonOf(prev));
    queue.offer(live(prev));
    queue.offer(live(next));
    expect(log).toHaveLength(1);
    queue.finish();
    expect(log[0]!.finished).toBe(true);
    expect(queue.offer(live(next, 1, { roundDoc: doc }))).toEqual([]);
    expect(log).toHaveLength(1);
    // Internal offer on a newer view after finish() re-records deferred for that new view's own late doc.
    const next2 = {
      ...nextMid(7),
      resolved: 3,
      players: (next as LiveView).players.map((p) => (p.id === pid(0) ? { ...p, score: 2 } : p)),
    } as GameViewLoose;
    const newer = queue.offer(live(next2));
    expect(newer.flatMap((s) => s.motions).map((m) => m.kind)).toEqual(["scoreTick"]);
    expect(log).toHaveLength(2);
    const late = queue.offer(live(next2, 1, { roundDoc: doc }));
    expect(late.map((s) => s.step)).toEqual(["result"]);
    expect(late.flatMap((s) => s.motions)).toEqual([{ kind: "scoreTick", id: pid(0), delay: 500, duration: 250, easing: "ease-out" }]);
    expect(log).toHaveLength(3);
  });

  test("a baseline view whose doc arrives later plays no deferred motion", () => {
    const { queue, log } = harness();
    const prev = judging(5);
    const next = nextMid(6);
    const doc = docFor(wonOf(prev));
    queue.offer(live(prev));
    queue.offer(live(next, 1, { confirmed: false, conn: "saved" }));
    expect(queue.offer(live(next, 1, { roundDoc: doc }))).toEqual([]);
    expect(log).toHaveLength(0);
  });
});
