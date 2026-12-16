import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { act, renderHook } from "@testing-library/react";
import type { AvatarTable } from "./avatarState";

// V2, S1, S4 (#181): the avatar waiting clock schedules one timeout at the next boundary, uses an injected clock and
// scheduler, and does no timer work under reduced motion/pause or after unmount.
type Deps = { now: () => number; set: (fn: () => void, ms: number) => number; clear: (id: number) => void };
type Loop = "idle" | "writing" | "thinking" | "bored" | "impatient" | "still" | "toss";
type Hook = (table: AvatarTable | null, still: boolean, deps?: Deps) => Map<string, Loop> | null;
const load = async (): Promise<Hook> => {
  expect(existsSync(new URL("./useAvatarClock.ts", import.meta.url))).toBe(true);
  const mod = await import("./useAvatarClock");
  return mod.useAvatarClock as unknown as Hook;
};

const waitTable = (emote: string | null = null): AvatarTable => ({
  base: "submitting",
  judgeId: null,
  seats: [{ id: "p_a", status: "active", isJudge: false, played: true, score: 0, gone: false, emote }],
});
const idleTable = (): AvatarTable => ({
  base: "lobby",
  judgeId: null,
  seats: [{ id: "p_a", status: "active", isJudge: false, played: false, score: 0, gone: false, emote: null }],
});

function harness() {
  let now = 0;
  let next = 0;
  let sets = 0;
  const timers = new Map<number, { fn: () => void; ms: number; at: number }>();
  const cleared: number[] = [];
  const deps: Deps = {
    now: () => now,
    set: (fn, ms) => {
      sets++;
      const id = ++next;
      timers.set(id, { fn, ms, at: now + ms });
      return id;
    },
    clear: (id) => {
      cleared.push(id);
      timers.delete(id);
    },
  };
  return {
    deps,
    timers,
    cleared,
    get sets() { return sets; },
    stepTo(target: number) {
      now = target;
      const due = [...timers.entries()].filter(([, t]) => t.at <= target);
      act(() => { for (const [, t] of due) t.fn(); });
    },
  };
}

describe("useAvatarClock (#181)", () => {
  test("one timeout at the next boundary walks idle -> bored at 3 s -> impatient at 20 s -> still at 60 s, then stops", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result, unmount } = renderHook(({ t }: { t: AvatarTable }) => useAvatarClock(t, false, h.deps), { initialProps: { t: waitTable() } });
    expect(result.current!.get("p_a")).toBe("idle");
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([3000]);
    h.stepTo(3000);
    expect(result.current!.get("p_a")).toBe("bored");
    expect(h.timers.size).toBe(1);
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([17000]);
    h.stepTo(20000);
    expect(result.current!.get("p_a")).toBe("impatient");
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([40000]);
    h.stepTo(60000);
    expect(result.current!.get("p_a")).toBe("still");
    expect(h.timers.size).toBe(0);
    unmount();
  });

  test("an equal view keeps the sighting and schedules only the remaining time to the boundary", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result, rerender } = renderHook(({ t }: { t: AvatarTable }) => useAvatarClock(t, false, h.deps), { initialProps: { t: waitTable() } });
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([3000]);
    h.stepTo(1000);
    rerender({ t: waitTable() });
    expect(result.current!.get("p_a")).toBe("idle");
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([2000]);
  });

  test("a pose-key change resets the sighting; a non-waiting table schedules nothing", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result, rerender } = renderHook(({ t }: { t: AvatarTable }) => useAvatarClock(t, false, h.deps), { initialProps: { t: waitTable() } });
    h.stepTo(10000);
    expect(result.current!.get("p_a")).toBe("bored");
    const writing: AvatarTable = { ...waitTable(), seats: [{ ...waitTable().seats[0]!, played: false, status: "writing" }] };
    rerender({ t: writing });
    expect(result.current!.get("p_a")).toBe("writing");
    expect(h.timers.size).toBe(0);
    rerender({ t: waitTable() });
    expect(result.current!.get("p_a")).toBe("idle");
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([3000]);
    rerender({ t: idleTable() });
    expect(result.current!.get("p_a")).toBe("idle");
    expect(h.timers.size).toBe(0);
  });

  test("talk suppresses the waiting loop timer while set and the prior timed pose resumes on clear", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result, rerender } = renderHook(({ t }: { t: AvatarTable }) => useAvatarClock(t, false, h.deps), { initialProps: { t: waitTable("Hi") } });
    expect(result.current!.get("p_a")).toBe("idle");
    expect(h.sets).toBe(0);
    expect(h.timers.size).toBe(0);
    h.stepTo(25000);
    rerender({ t: waitTable(null) });
    expect(result.current!.get("p_a")).toBe("impatient");
    expect([...h.timers.values()].map((t) => t.ms)).toEqual([35000]);
  });

  test("reduced motion/pause (still) schedules no timer and reads still; clearing still cancels and unmount clears", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result, rerender, unmount } = renderHook(({ t, still }: { t: AvatarTable; still: boolean }) => useAvatarClock(t, still, h.deps), { initialProps: { t: waitTable(), still: true } });
    expect(result.current!.get("p_a")).toBe("still");
    expect(h.sets).toBe(0);
    expect(h.timers.size).toBe(0);
    rerender({ t: waitTable(), still: false });
    expect(result.current!.get("p_a")).toBe("idle");
    expect(h.timers.size).toBe(1);
    const pending = [...h.timers.keys()][0]!;
    rerender({ t: waitTable(), still: true });
    expect(result.current!.get("p_a")).toBe("still");
    expect(h.cleared).toContain(pending);
    expect(h.timers.size).toBe(0);
    rerender({ t: waitTable(), still: false });
    const second = [...h.timers.keys()][0]!;
    unmount();
    expect(h.cleared).toContain(second);
  });

  test("a null table does no work", async () => {
    const useAvatarClock = await load();
    const h = harness();
    const { result } = renderHook(() => useAvatarClock(null, false, h.deps));
    expect(result.current).toBeNull();
    expect(h.sets).toBe(0);
  });
});
