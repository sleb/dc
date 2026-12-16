import { beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent } from "@testing-library/react";
import { setReduceMotion } from "../lib/reduceMotion";
import { renderGame } from "../../test/game";
import { tableView } from "../../test/tableFixtures";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "../screens/Game";
import { MotionDepsContext, stageSeam } from "./useMotion";
import type { ViewDocLoose } from "@dc/contracts";

// The lazy stage seam (LLD 7 section 10.1, #179): the stage chunk loads on first use; a plan offered before it has loaded plays
// nothing, and a failed chunk import neither throws nor is unhandled, and is retried by the next plan.
const real = stageSeam.import;
let calls: number;
const animate = () => (calls++, { cancel() {}, onfinish: null as (() => void) | null });
const rect = () => ({ left: 5, top: 5, width: 100, height: 60 });
const bump = (doc: ViewDocLoose, version: number): ViewDocLoose => ({ ...doc, version, view: { ...doc.view!, version } }) as ViewDocLoose;
const SUBMITTED = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING", viewerSubmitted: true } as const;
const HAND = { n: 5, phase: "PLAYING", roundPhase: "SUBMITTING" } as const;
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);

async function deal() {
  const v = await renderGame(<MotionDepsContext value={{ animate, rect }}><GameBody gameId="g" /></MotionDepsContext>, null);
  await v.push(tableView(SUBMITTED));
  await v.push(bump(tableView(HAND), 10));
  return v;
}

beforeEach(() => {
  resetSessions();
  setReduceMotion(false);
  stageSeam.import = real;
  stageSeam.reset();
  calls = 0;
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});

describe("the lazy motion stage", () => {
  test("a plan offered before the stage has loaded plays nothing and does not throw", async () => {
    let release!: () => void;
    stageSeam.import = () => new Promise<Awaited<ReturnType<typeof real>>>((resolve) => (release = () => void real().then(resolve)));
    await deal();
    expect(calls).toBe(0);
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(unhandled).toHaveLength(0);
  });

  test("a failed chunk import does not throw or go unhandled, and a later plan retries it", async () => {
    let attempts = 0;
    stageSeam.import = () => (attempts++, Promise.reject(new Error("chunk failed")));
    await deal();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(0);
    expect(unhandled).toHaveLength(0);
    expect(attempts).toBeGreaterThan(1); // the mount attempt and the plan's own
    stageSeam.import = real;
    const v = await deal();
    expect(calls).toBeGreaterThan(0);
    v.unmount();
  });

  test("pointerdown and keydown on the scene root before the chunk loads or after a failed import never throw", async () => {
    let release!: () => void;
    stageSeam.import = () => new Promise<Awaited<ReturnType<typeof real>>>((resolve) => (release = () => void real().then(resolve)));
    const pending = await deal();
    const root = pending.container.querySelector<HTMLElement>("[data-table-scene]")!;
    expect(root).not.toBeNull();
    await act(async () => {
      expect(() => fireEvent.pointerDown(root)).not.toThrow();
      expect(() => fireEvent.keyDown(root, { key: "Tab" })).not.toThrow();
    });
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
    pending.unmount();

    stageSeam.reset();
    stageSeam.import = () => Promise.reject(new Error("chunk failed"));
    const failed = await deal();
    await new Promise((r) => setTimeout(r, 20));
    const failedRoot = failed.container.querySelector<HTMLElement>("[data-table-scene]")!;
    expect(failedRoot).not.toBeNull();
    await act(async () => {
      expect(() => fireEvent.pointerDown(failedRoot)).not.toThrow();
      expect(() => fireEvent.keyDown(failedRoot, { key: "Tab" })).not.toThrow();
    });
    expect(unhandled).toHaveLength(0);
    failed.unmount();
  });

  test("with the stage loaded before the first push, the plan animates", async () => {
    await real(); // warm the module cache so the mount's import resolves within the first act
    const v = await deal();
    expect(calls).toBeGreaterThan(0);
    v.unmount();
  });

  test("MO15 reduced motion: the stage is loaded and still no animate call is made", async () => {
    setReduceMotion(true);
    const v = await deal();
    expect(stageSeam.loaded()).toBe(true);
    expect(calls).toBe(0);
    setReduceMotion(false);
    v.unmount();
  });
});
