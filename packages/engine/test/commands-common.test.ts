import { describe, expect, test } from "bun:test";
import type { Command } from "@dc/contracts";
import { effects, field, invalid, seatOf } from "../src/commands/common";
import type { Input } from "../src/registry";
import { GAME_ID, makeGame, makePlayer, pid } from "./support/factories";

describe("command scaffolding", () => {
  test("effects is a fresh default Handled tail on every call", () => {
    const a = effects();
    const b = effects();
    expect(a).toEqual({ draftChanges: [], roundRecords: [], redactEnvelope: false, aggregateChanged: true });
    expect(a).not.toBe(b);
    expect(a.draftChanges).not.toBe(b.draftChanges);
  });

  test("invalid is the INVALID_ARGUMENT rejection", () => {
    expect(invalid()).toEqual({ code: "INVALID_ARGUMENT" });
  });

  test("field reads only a named own property from a command-shaped object", () => {
    expect(field({ cardId: "c1" } as object, "cardId")).toBe("c1");
    expect(field({ cardId: "c1" } as object, "missing")).toBeUndefined();
    expect(field(Object.create({ cardId: "inherited" }) as object, "cardId")).toBe("inherited");
  });

  test("seatOf resolves the actor's seat from the roles", () => {
    const mine = makePlayer(2);
    const game = makeGame({ players: [makePlayer(1), mine] });
    const i = { state: game, roles: { playerId: mine.id } } as unknown as Input<Command>;
    expect(seatOf(i).id).toBe(mine.id);
    expect(seatOf(i).id).toBe(pid(2));
    expect(GAME_ID).toBe(game.id);
  });
});
