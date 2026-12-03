import { describe, expect, test } from "bun:test";
import { coded, fakeGameDeps, flush } from "../../test/fakes/fakeGameDeps";
import { CallError } from "../firebase/callable";
import { classify, retryLoop, type Phase, type Settled } from "./retry";

const outdated = new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" });
const fail = (code: string) => new CallError(`functions/${code}`);

function run(error: () => unknown, setup?: (f: ReturnType<typeof fakeGameDeps>) => void) {
  const f = fakeGameDeps();
  setup?.(f);
  const at: number[] = [];
  const phases: Phase[] = [];
  const settled: Settled<string>[] = [];
  const state = { ok: false };
  const attempt = async () => {
    at.push(f.now());
    if (state.ok) return "done";
    throw error();
  };
  const loop = retryLoop(attempt, (s) => settled.push(s), (p) => phases.push(p), f.deps);
  return { f, at, phases, settled, state, loop };
}

describe("commands/retry (LLD 7 section 5.2, LLD 5 section 6.5)", () => {
  test("T4 T5 classification", () => {
    for (const code of ["aborted", "unavailable", "deadline-exceeded"]) expect(classify(fail(code))).toBe("transient");
    expect(classify(fail("unauthenticated"))).toBe("auth");
    expect(classify(fail("invalid-argument"))).toBe("bug");
    expect(classify(fail("resource-exhausted"))).toBe("limit");
    expect(classify(outdated)).toBe("outdated");
    for (const e of [fail("internal"), fail("failed-precondition"), fail("permission-denied"), new CallError("invalid_response"), coded("unknown"), null]) expect(classify(e)).toBe("internal");
  });

  test("T4 five retries at 0.5, 1, 2, 4, 8 s times the jitter, then still_trying and nothing more", async () => {
    for (const jitter of [1, 0.5]) {
      const r = run(() => fail("unavailable"), (f) => (f.randomValue = jitter));
      await r.f.advance(120_000);
      expect(r.at.slice(1).map((t, i) => t - r.at[i]!)).toEqual([500, 1000, 2000, 4000, 8000].map((d) => d * jitter));
      expect([r.phases.at(-1), r.settled, r.f.timerCount()]).toEqual(["still_trying", [], 0]);
    }
  });

  test("T4 a kick skips a backoff wait; from still_trying it restarts the whole schedule; in flight it does nothing", async () => {
    const r = run(() => fail("aborted"));
    r.loop.kick(); // still in flight
    expect(r.at).toEqual([0]);
    await flush();
    r.loop.kick();
    expect(r.at).toEqual([0, 0]);
    await r.f.advance(120_000);
    const count = r.at.length;
    expect([count, r.phases.at(-1)]).toEqual([6, "still_trying"]);
    r.loop.kick();
    await r.f.advance(120_000);
    expect(r.at.length - count).toBe(6);
    r.state.ok = true;
    r.loop.kick();
    await flush();
    expect(r.settled).toEqual([{ value: "done" }]);
  });

  test("T5 internal online retries once after 1 s (no jitter); offline it takes the full schedule", async () => {
    for (const error of [fail("internal"), new CallError("invalid_response")]) {
      const online = run(() => error, (f) => (f.randomValue = 0.5));
      await online.f.advance(120_000);
      expect([online.at, online.phases.at(-1)]).toEqual([[0, 1000], "still_trying"]);
    }
    const offline = run(() => fail("internal"), (f) => (f.isOnline = false));
    await offline.f.advance(120_000);
    expect(offline.at).toEqual([0, 500, 1500, 3500, 7500, 15_500]);
  });

  test("T7 definitive failures settle at once", async () => {
    for (const [error, failure] of [[fail("invalid-argument"), "bug"], [fail("resource-exhausted"), "limit"], [fail("unauthenticated"), "auth"], [outdated, "outdated"]] as const) {
      const r = run(() => error);
      await r.f.advance(120_000);
      expect([r.at, r.settled]).toEqual([[0], [{ failure }]]);
    }
  });

  test("T11 cancel clears the timer and ignores a late answer", async () => {
    const waiting = run(() => fail("unavailable"));
    await flush();
    waiting.loop.cancel();
    expect(waiting.f.timerCount()).toBe(0);
    const inFlight = run(() => fail("unavailable"));
    inFlight.state.ok = true;
    inFlight.loop.cancel();
    inFlight.loop.kick();
    await flush();
    expect([inFlight.settled, inFlight.at]).toEqual([[], [0]]);
  });
});
