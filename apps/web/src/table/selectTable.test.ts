import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { HAND_MARKER, SUBMISSION_MARKER, pid, tableView, tableViewOf, type TableViewOptions } from "../../test/tableFixtures";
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

  // #232: the room code is projected from the viewer's own field or the host panel only; a broadcast spectator has none.
  test("roomCode comes from you.roomCode or host.roomCode only, and viewerIsHost from audience host or a host seat", () => {
    const player = selectTable(tableViewOf({ n: 4, phase: "LOBBY" }))!;
    expect(player.roomCode).toBe("BCDF");
    expect(player.viewerIsHost).toBe(false);
    const hostSeat = selectTable(tableViewOf({ n: 4, phase: "LOBBY", viewerIndex: 0 }))!;
    expect(hostSeat.roomCode).toBe("BCDF");
    expect(hostSeat.viewerIsHost).toBe(true);
    const hostPanel = selectTable(tableViewOf({ n: 4, phase: "LOBBY", audience: "host" }))!;
    expect(hostPanel.roomCode).toBe("BCDF");
    expect(hostPanel.viewerIsHost).toBe(true);
    const spectator = selectTable(tableViewOf({ n: 4, phase: "LOBBY", audience: "spectator" }))!;
    expect(spectator.roomCode).toBeNull();
    expect(spectator.viewerIsHost).toBe(false);
    expect(selectTable(tableViewOf({ n: 4, phase: "WRITING" }))!.roomCode).toBe("BCDF");
    expect(JSON.stringify(player)).not.toMatch(/yourSubmission|myVotes|powerUsage|draft/);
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

  // #192: the over result model ranks 1..N by score descending then joinOrder ascending, includes departed seats, marks
  // the viewer and derives the winner name from winnerId on FINISHED only. ENDED carries no winner.
  test("the result model ranks all players by score then joinOrder, marks the viewer and keeps departed seats", () => {
    const model = selectTable(tableViewOf({ n: 5, phase: "FINISHED", viewerIndex: 2, departed: [3], scores: { 0: 0, 1: 0, 2: 3, 3: 1, 4: 3 } }))!;
    expect(model.result.ended).toBe(false);
    expect(model.result.winnerId).toBe(pid(0));
    expect(model.result.winnerName).toBe("Name0");
    // Score 3 tie: joinOrder 0 (Name4 joined last, joinOrder 4) after Name2? No: joinOrder 2 (Name2) before joinOrder 4 (Name4).
    expect(model.result.rows.map((r) => r.id)).toEqual([pid(2), pid(4), pid(3), pid(0), pid(1)]);
    expect(model.result.rows.map((r) => r.score)).toEqual([3, 3, 1, 0, 0]);
    expect(model.result.rows.map((r) => r.joinOrder)).toEqual([2, 4, 3, 0, 1]);
    expect(model.result.rows.filter((r) => r.isViewer).map((r) => r.id)).toEqual([pid(2)]);
    expect(model.result.rows.some((r) => r.id === pid(3))).toBe(true); // departed seat still ranked
    expect(model.result.rows.map((r) => r.name)).toEqual(["Name2", "Name4", "Name3", "Name0", "Name1"]);
  });

  test("a tie keeps joinOrder ascending whatever the players[] order; ENDED has no winner", () => {
    const doc = tableView({ n: 4, phase: "FINISHED", viewerIndex: 1 });
    const view = doc.view as { players: Array<{ id: string; score: number; joinOrder: number }> };
    const tied = view.players.map((p) => ({ ...p, score: p.id === pid(3) ? 3 : p.id === pid(1) ? 3 : 0 }));
    const reversed = { ...doc, view: { ...view, players: [...tied].reverse() } } as typeof doc;
    const model = selectTable(reversed.view!)!;
    expect(model.result.rows.map((r) => r.id)).toEqual([pid(1), pid(3), pid(0), pid(2)]);
    expect(model.result.rows.map((r) => r.isViewer)).toEqual([true, false, false, false]);
    const ended = selectTable(tableViewOf({ n: 4, phase: "ENDED" }))!;
    expect(ended.ended).toBe(true);
    expect(ended.result.ended).toBe(true);
    expect(ended.result.winnerId).toBeNull();
    expect(ended.result.winnerName).toBeNull();
    expect(ended.result.rows).toHaveLength(4);
  });

  // #253: the submitting pool is back-only for every audience, including the viewer's own play; selectTable projects no
  // `own` field or `PoolOwn` type and never reads `you.yourSubmission`. Judging reveal order is unchanged.
  const ownPoolProblems = (source: string): string[] => {
    const problems: string[] = [];
    if (/\bPoolOwn\b/.test(source)) problems.push("PoolOwn");
    if (/type Pool\s*=\s*\{[^}]*\bown\b/.test(source)) problems.push("own in Pool");
    if (/\bown\s*:\s*PoolOwn/.test(source) || /\bown\s*:\s*base/.test(source)) problems.push("own field");
    if (/yourSubmission/.test(source)) problems.push("yourSubmission read");
    return problems;
  };
  test("submitting pool is identical face-down backs for every audience including the submitted viewer's own play; no own field or PoolOwn type", () => {
    const viewerCases: Array<[TableViewOptions, number]> = [
      [{ n: 5, phase: "PLAYING", viewerSubmitted: true, played: [0, 2, 3], viewerIndex: 2 }, 3],
      [{ n: 5, phase: "PLAYING", viewerSubmitted: true, played: [0, 2, 3], viewerIndex: 3 }, 3],
      [{ n: 4, phase: "PLAYING", viewerSubmitted: true, played: [0, 2], viewerIndex: 0 }, 2],
      [{ n: 5, phase: "PLAYING", played: [0, 2, 3], viewerIndex: 2 }, 3],
      [{ n: 5, phase: "PLAYING", played: [0, 2, 3], viewerIndex: 2, viewerSubmitted: false }, 3],
      [{ n: 5, phase: "PLAYING", viewerSubmitted: true, played: [0], viewerIndex: 2 }, 1],
    ];
    for (const [o, count] of viewerCases) {
      const model = selectTable(tableViewOf(o))!;
      expect(model.base).toBe("submitting");
      expect(model.pool).toEqual({ faceDown: count, faceUp: [] });
      expect(JSON.stringify(model.pool)).not.toContain(SUBMISSION_MARKER);
      expect(JSON.stringify(model)).not.toMatch(/yourSubmission|myVotes|powerUsage|draft|pitch/);
      expect(Object.keys(model.pool).sort()).toEqual(["faceDown", "faceUp"]);
    }
    for (const audience of ["spectator", "host"] as const) {
      const m = selectTable(tableViewOf({ n: 5, phase: "PLAYING", played: [0, 2, 3], viewerSubmitted: true, viewerIndex: 2, audience }))!;
      expect(m.pool).toEqual({ faceDown: 3, faceUp: [] });
    }
    const judging = selectTable(tableViewOf({ n: 5, phase: "PLAYING", roundPhase: "JUDGING", played: [0, 2, 3], viewerSubmitted: true, viewerIndex: 2 }))!;
    expect(judging.base).toBe("judging");
    expect(judging.pool.faceDown).toBe(0);
    expect(judging.pool.faceUp).toHaveLength(3);
    expect(Object.keys(judging.pool).sort()).toEqual(["faceDown", "faceUp"]);
    // Planted control: a reintroduced own field fails the exact pool equality.
    const planted = { faceDown: 2, faceUp: [], own: { cardId: "c_h000000000", index: 1 } };
    expect(planted).not.toEqual({ faceDown: 3, faceUp: [] });
    expect(Object.keys(planted).sort()).not.toEqual(["faceDown", "faceUp"]);
    // Source guard: no PoolOwn type, own field or yourSubmission read remains in selectTable.ts.
    const source = readFileSync(new URL("./selectTable.ts", import.meta.url), "utf8");
    expect(ownPoolProblems(source)).toEqual([]);
    expect(ownPoolProblems(`${source}\nexport type PoolOwn = { cardId: string; index: number };\nconst p = { own: { cardId, index } };\nconst x = view.you.yourSubmission?.cardId;`))
      .toEqual(expect.arrayContaining(["PoolOwn", "own field", "yourSubmission read"]));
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
