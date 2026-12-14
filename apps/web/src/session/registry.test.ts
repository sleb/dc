import { expect, test } from "bun:test";
import { memoryKv } from "../../test/fakes/fakeKv";
import { createRegistry, type GameRecord } from "./registry";

test("registry: seats and games round-trip, delete, and stay separate stores", async () => {
  const seats = memoryKv();
  const games = memoryKv();
  const r = createRegistry(seats, games);
  const game: GameRecord = { role: "seat", name: "Ann", lastOpenedAt: 1, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 2 };
  await r.putSeat("g", { secret: "s", playerId: "p_abcdefgh" });
  await r.putGame("g", game);
  expect(await r.getSeat("g")).toEqual({ secret: "s", playerId: "p_abcdefgh" });
  expect(await r.getGame("g")).toEqual(game);
  expect(seats.keys()).toEqual(["g"]);
  await r.deleteSeat("g");
  await r.deleteGame("g");
  expect(await r.getSeat("g")).toBeUndefined();
  expect(await r.getGame("g")).toBeUndefined();
});

test("registry: forgetSecret drops the seat only while it still holds that secret", async () => {
  const r = createRegistry(memoryKv(), memoryKv());
  await r.putSeat("g", { secret: "new", playerId: "p_abcdefgh" });
  await r.forgetSecret("g", "old");
  expect(await r.getSeat("g")).toEqual({ secret: "new", playerId: "p_abcdefgh" });
  await r.forgetSecret("g", "new");
  expect(await r.getSeat("g")).toBeUndefined();
});

test("markSeenResolved advances an existing record only, never regresses and never creates one", async () => {
  const r = createRegistry(memoryKv(), memoryKv());
  await r.markSeenResolved("missing", 2);
  expect(await r.getGame("missing")).toBeUndefined();
  const game: GameRecord = { role: "spectator", lastOpenedAt: 1, lastSeenResolved: 1, lastWaitingOnMe: false, lastSeenAt: 2 };
  await r.putGame("g", game);
  await r.markSeenResolved("g", 3);
  expect((await r.getGame("g"))?.lastSeenResolved).toBe(3);
  await r.markSeenResolved("g", 2);
  expect((await r.getGame("g"))?.lastSeenResolved).toBe(3);
});

test("#126 markSeenDeparture adds a departed id to an existing record once, and never creates one", async () => {
  const r = createRegistry(memoryKv(), memoryKv());
  await r.markSeenDeparture("missing", "p_abcdefgh");
  expect(await r.getGame("missing")).toBeUndefined();
  await r.putGame("g", { role: "spectator", lastOpenedAt: 1, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 2 });
  await r.markSeenDeparture("g", "p_abcdefgh");
  await r.markSeenDeparture("g", "p_abcdefgh");
  await r.markSeenDeparture("g", "p_bbcdefgh");
  expect((await r.getGame("g"))?.seenDepartures).toEqual(["p_abcdefgh", "p_bbcdefgh"]);
  await r.deleteGame("g"); // leave, removal, deletion and Gone delete the record (cleanupGame, WC15), and the seen ids with it
  expect(await r.getGame("g")).toBeUndefined();
});

test("#178 markFinished records the final phase on an existing record only, once, and a stored record without it still lists", async () => {
  const r = createRegistry(memoryKv(), memoryKv());
  await r.markFinished("missing", "FINISHED");
  expect(await r.getGame("missing")).toBeUndefined();
  const old: GameRecord = { role: "seat", lastOpenedAt: 1, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 2 };
  await r.putGame("g", old);
  expect((await r.listGames())[0]!.finalPhase).toBeUndefined(); // a record stored before this field existed
  await r.markFinished("g", "FINISHED");
  await r.markFinished("g", "FINISHED");
  expect((await r.getGame("g"))?.finalPhase).toBe("FINISHED");
  await r.markFinished("g", "ENDED"); // a game's final phase never changes; the first write stands
  expect((await r.getGame("g"))?.finalPhase).toBe("FINISHED");
  expect((await r.listGames())[0]).toEqual({ ...old, finalPhase: "FINISHED", gameId: "g" });
});

test("listGames returns every remembered game, most recently opened first", async () => {
  const r = createRegistry(memoryKv(), memoryKv());
  const record = (lastOpenedAt: number): GameRecord => ({ role: "seat", lastOpenedAt, lastSeenResolved: 0, lastWaitingOnMe: false, lastSeenAt: 0 });
  expect(await r.listGames()).toEqual([]);
  await r.putGame("old", record(1));
  await r.putGame("new", record(2));
  expect((await r.listGames()).map((g) => [g.gameId, g.lastOpenedAt])).toEqual([["new", 2], ["old", 1]]);
});
