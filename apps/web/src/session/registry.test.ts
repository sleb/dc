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
