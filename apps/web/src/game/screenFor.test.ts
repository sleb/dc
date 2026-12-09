import { expect, test } from "bun:test";
import { DEPARTED_REASONS, YOU_TURNS, type GameViewLoose } from "@dc/contracts";
import { FIXTURE_NAMES, parsed } from "../../test/fixtures";
import { screenFor } from "./screenFor";

const view = (name: string) => parsed(name).view!;

// T7 (LLD 7 sections 7.1 and 11.1).
test("T7 every fixture maps to a screen, none to unknown", () => {
  expect(FIXTURE_NAMES).toHaveLength(43);
  for (const name of FIXTURE_NAMES) {
    const v = parsed(name).view;
    if (v) expect([name, screenFor(v)]).not.toEqual([name, "unknown"]);
  }
});

test("T7 the audience and the turn choose the screen", () => {
  expect(screenFor(view("departed__left"))).toBe("departed");
  expect(screenFor(view("lobby__spectator"))).toBe("board");
  expect(screenFor(view("lobby__unseatedHost"))).toBe("lobby");
  expect(screenFor(view("lobby__host"))).toBe("lobby");
  const base = view("lobby__player") as Extract<GameViewLoose, { audience: "player" }>;
  const at = (turn: string, isJudge = false) => screenFor({ ...base, you: { ...base.you, turn, isJudge } });
  const screens: Record<string, string> = { lobby: "lobby", write: "write", ready: "ready", submit: "hand", submitted: "submitted", judge: "judgeReveal", judge_wait: "judgingWait", wait: "judgingWait", sit_out: "sitOut", paused: "paused", over: "over" };
  for (const turn of YOU_TURNS) expect([turn, at(turn) as string]).toEqual([turn, screens[turn]!]);
  expect(at("judge_wait", true)).toBe("judgingWait"); // a judge is never judge_wait, but the mapping does not depend on isJudge
  expect(at("wait", true)).toBe("judgeWait");
  expect(at("something_new")).toBe("unknown");
  expect(DEPARTED_REASONS.length).toBeGreaterThan(0);
});
