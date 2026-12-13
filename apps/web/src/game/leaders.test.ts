import { describe, expect, test } from "bun:test";
import { isLeader, topScore } from "./leaders";

// The one leader rule (LLD 7 section 7.1a, #159): nobody leads at 0; every seat at the top score leads.
describe("leaders", () => {
  test("topScore is the highest score, or 0 for nobody", () => {
    expect(topScore([])).toBe(0);
    expect(topScore([{ score: 1 }, { score: 4 }, { score: 2 }])).toBe(4);
  });

  test("nobody is a leader while the top score is 0", () => {
    const players = [{ score: 0 }, { score: 0 }];
    expect(players.map((p) => isLeader(p, topScore(players)))).toEqual([false, false]);
  });

  test("every seat at the top score is a leader; others are not", () => {
    const players = [{ score: 3 }, { score: 1 }, { score: 3 }];
    expect(players.map((p) => isLeader(p, topScore(players)))).toEqual([true, false, true]);
  });
});
