import { describe, expect, test } from "bun:test";
import type { GameViewLoose } from "@dc/contracts";
import type { ViewDocLoose } from "@dc/contracts";
import { parsed } from "../../test/fixtures";
import { announcement } from "./announce";

// A4 (WC12, LLD 7 section 9.2): the one polite live region announces a remote transition into a waited-on state once,
// and a new resolved round; it never announces the viewer's own action or a plain snapshot.
const live = (name: string) => parsed(name).view as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
const doc = (name: string) => parsed(name) as ViewDocLoose;

describe("announcement (A4, LLD 7 section 9.2)", () => {
  test("a remote transition into a waited-on state says it is your turn and the screen's line", () => {
    const message = announcement(live("lobby__player"), live("submitting__player-unsubmitted"), "remote");
    expect(message).toContain("It's your turn");
    expect(message).toContain("red card");
  });

  test("the same waited-on state on later snapshots is silent", () => {
    const next = live("submitting__player-unsubmitted");
    expect(announcement(next, { ...next, version: next.version + 1 }, "remote")).toBeNull();
  });

  test("the viewer's own action never announces", () => {
    expect(announcement(live("submitting__player-unsubmitted"), live("submitting__player-submitted"), "own")).toBeNull();
  });

  test("a new resolved round announces the result once", () => {
    const prev = live("submitting__player-submitted");
    const next = { ...prev, version: prev.version + 1, resolved: prev.resolved + 1 };
    expect(announcement(prev, next, "remote")).toContain(`Round ${next.resolved}`);
    expect(announcement(next, { ...next, version: next.version + 1 }, "remote")).toBeNull();
  });

  test("hosts, spectators and departed views get no player turn announcement", () => {
    expect(announcement(null, parsed("submitting__spectator").view as GameViewLoose, "remote")).toBeNull();
    expect(announcement(null, parsed("departed__left").view as GameViewLoose, "remote")).toBeNull();
  });

  test("the screen line matches the turn", () => {
    expect(announcement(live("lobby__player"), live("writing__player-writer"), "remote")).toContain("write your cards");
    expect(announcement(live("lobby__player"), live("judging__judge"), "remote")).toContain("judge");
    expect(doc("judging__judge").view).toBeDefined();
  });
});
