import { describe, expect, test } from "bun:test";
import type { GameViewLoose } from "@dc/contracts";
import type { ViewDocLoose } from "@dc/contracts";
import { parsed } from "../../test/fixtures";
import { tableViewOf } from "../../test/tableFixtures";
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

  // #172: the aggregate progress text is gone; another seat playing stays silent (guard, green from the start).
  test("another seat playing changes no announcement", () => {
    const prev = live("submitting__player-unsubmitted");
    const next = { ...prev, version: prev.version + 1, round: { ...prev.round!, submittedBy: [...prev.round!.submittedBy, "p_aaaaaaae"] } };
    expect(announcement(prev, next, "remote")).toBeNull();
  });

  // A1 (#166; LLD 7 section 9.2): three remote changes in one view are one line, in the order a person needs them:
  // who left, that it is now their turn (with the screen's line), then that the round is in.
  test("a leave, a new turn and a new result in one remote view are one line in that order", () => {
    const before = tableViewOf({ n: 4, phase: "PLAYING", roundPhase: "SUBMITTING", played: [0] }) as Extract<GameViewLoose, { kind: "live"; audience: "player" }>;
    const you = before.you.playerId;
    const gone = before.players.find((p) => p.id !== you)!;
    const after: Extract<GameViewLoose, { kind: "live"; audience: "player" }> = {
      ...before,
      version: before.version + 1,
      resolved: before.resolved + 1,
      waitingOn: [you],
      players: before.players.map((p) => (p.id === gone.id ? { ...p, status: "left" as const, departure: { round: 2, withdrawn: false } } : p)),
    };
    expect(announcement(before, after, "remote")).toBe(`${gone.name} left It's your turn. Pick a red card. Round 2 is in.`);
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

  // #126: a remote departure in the current round is told once to every live audience, by name; another round's is not.
  test("a remote departure in the current round is announced once, for players, the host and spectators", () => {
    for (const name of ["judging__player-submitter", "judging__host", "submitting__spectator"]) {
      const before = parsed(name).view as Extract<GameViewLoose, { kind: "live" }>;
      const round = before.round!.number;
      const gone = before.players.find((p) => p.id !== (before.audience === "player" ? before.you.playerId : ""))!;
      const after = { ...before, version: before.version + 1, players: before.players.map((p) => (p.id === gone.id ? { ...p, status: "removed", departure: { round, withdrawn: false } } : p)) };
      expect([name, announcement(before, after, "remote")]).toEqual([name, `${gone.name} was removed`]);
      expect([name, announcement(after, { ...after, version: after.version + 1 }, "remote")]).toEqual([name, null]);
      const other = { ...before, version: before.version + 1, players: before.players.map((p) => (p.id === gone.id ? { ...p, status: "left", departure: { round: round + 1, withdrawn: true } } : p)) };
      expect([name, announcement(before, other, "remote")]).toEqual([name, null]);
    }
  });
});
