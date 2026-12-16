import { describe, expect, test } from "bun:test";
import { HAND_MARKER, pid, tableViewOf } from "../../test/tableFixtures";
import { selectTable } from "./selectTable";

// The one reader of the view for the table (LLD 7 section 7.1a, the #144 whitelist).
describe("selectTable", () => {
  test("the base scene follows phase and round phase", () => {
    expect(selectTable(tableViewOf({ n: 4, phase: "LOBBY" }))!.base).toBe("lobby");
    expect(selectTable(tableViewOf({ n: 4, phase: "WRITING" }))!.base).toBe("writing");
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING" }))!.base).toBe("submitting");
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING", roundPhase: "JUDGING" }))!.base).toBe("judging");
    expect(selectTable(tableViewOf({ n: 4, phase: "FINISHED" }))!.base).toBe("over");
    expect(selectTable(tableViewOf({ n: 4, phase: "ENDED" }))!.base).toBe("over");
  });

  test("a departed view has no table", () => {
    expect(selectTable({ kind: "departed", audience: "departed", gameId: "gameaaaaaaaaaaaaaaaa", version: 1, reason: "left" })).toBeNull();
  });

  test("seats come in slot order with the public fields, the judge and the viewer", () => {
    const model = selectTable(tableViewOf({ n: 5, phase: "PLAYING", viewerIndex: 3 }))!;
    expect(model.n).toBe(5);
    expect(model.viewerSlot).toBe(3);
    expect(model.judgeId).toBe(pid(1));
    expect(model.target).toBe(8);
    expect(model.resolved).toBe(1);
    expect(model.round).toEqual({ number: 2, phase: "SUBMITTING" });
    expect(model.seats.map((s) => s.slot)).toEqual([0, 1, 2, 3, 4]);
    expect(model.seats.map((s) => s.name)).toEqual(["Name0", "Name1", "Name2", "Name3", "Name4"]);
    expect(model.seats.filter((s) => s.isJudge).map((s) => s.id)).toEqual([pid(1)]);
    expect(model.seats.filter((s) => s.isViewer).map((s) => s.id)).toEqual([pid(3)]);
    expect(model.seats.filter((s) => s.isHost).map((s) => s.id)).toEqual([pid(0)]);
    expect(model.seats.filter((s) => s.played).map((s) => s.id)).toEqual([pid(2)]);
    expect(model.seats[2]!.score).toBe(2);
  });

  test("layers: pause, departure and spectator; the result layer is never active here", () => {
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING" }))!.layers).toEqual([]);
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING", paused: true }))!.layers).toEqual(["pause"]);
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING", departed: [3] }))!.layers).toEqual(["departure"]);
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING", audience: "spectator", paused: true, departed: [3] }))!.layers).toEqual(["pause", "departure", "spectator"]);
    expect(selectTable(tableViewOf({ n: 4, phase: "PLAYING", audience: "host" }))!.layers).toEqual(["spectator"]);
    expect(selectTable(tableViewOf({ n: 4, phase: "LOBBY", audience: "host" }))!.layers).toEqual([]);
  });

  test("a spectator and an unseated host have no viewer and use slot 0", () => {
    for (const audience of ["spectator", "host"] as const) {
      const model = selectTable(tableViewOf({ n: 4, phase: "PLAYING", audience }))!;
      expect(model.viewerSlot).toBe(0);
      expect(model.seats.some((s) => s.isViewer)).toBe(false);
    }
  });

  test("a displaced seat is excluded and its replacement takes the slot", () => {
    const model = selectTable(tableViewOf({ n: 11, phase: "PLAYING", departed: [4] }))!;
    expect(model.n).toBe(10);
    expect(model.seats.length).toBe(10);
    expect(model.seats.find((s) => s.id === pid(4))).toBeUndefined();
    expect(model.seats.find((s) => s.slot === 4)!.id).toBe(pid(10));
  });

  test("departure and progress are carried, and the model holds no hand text", () => {
    const model = selectTable(tableViewOf({ n: 5, phase: "PLAYING", departed: [3], lateJoiner: true }))!;
    expect(model.seats[3]!.departure).toEqual({ round: 2, withdrawn: true });
    expect(model.seats[4]!.progress).toEqual({ saved: { red: 3, green: 0 }, target: { red: 10, green: 0 } });
    expect(JSON.stringify(model)).not.toContain(HAND_MARKER);
  });

  // #168: table talk is public live data carried into the seat model; a departed seat reads null even if a doc carried one.
  test("seats carry players[].talk; a cleared or departed seat reads null and no hand text enters the model", () => {
    const model = selectTable(tableViewOf({ n: 5, phase: "PLAYING", talk: { 0: "Ha!", 2: "Nice" } }))!;
    expect(model.seats.map((s) => [s.id, s.talk])).toEqual([
      [pid(0), "Ha!"], [pid(1), null], [pid(2), "Nice"], [pid(3), null], [pid(4), null],
    ]);
    const cleared = selectTable(tableViewOf({ n: 5, phase: "PLAYING", talk: { 2: null } }))!;
    expect(cleared.seats[2]!.talk).toBeNull();
    const departed = selectTable(tableViewOf({ n: 5, phase: "PLAYING", departed: [3], talk: { 3: "Wow" } }))!;
    expect(departed.seats[3]!.talk).toBeNull();
    expect(JSON.stringify(model)).not.toContain(HAND_MARKER);
    expect(JSON.stringify(model)).not.toMatch(/yourSubmission|myVotes|powerUsage|draft/);
  });

  // #159: the leader mark is derived from players[].score alone (no new view field).
  test("seats at the top score are leaders, and nobody is at 0", () => {
    const model = selectTable(tableViewOf({ n: 7, phase: "PLAYING" }))!;
    // Fixture scores are index % 4, so only index 3 reaches the top score of 3.
    expect(model.seats.filter((s) => s.leader).map((s) => s.id)).toEqual([pid(3)]);
    const view = tableViewOf({ n: 3, phase: "LOBBY" });
    const zeroed = view.kind === "live" ? { ...view, players: view.players.map((p) => ({ ...p, score: 0 })) } : view;
    expect(selectTable(zeroed)!.seats.some((s) => s.leader)).toBe(false);
  });
});
