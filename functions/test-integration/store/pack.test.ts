import { expect, test } from "bun:test";
import type { Command } from "@dc/contracts";
import { GameViewSchema } from "@dc/contracts";
import { create, db } from "./support/harness";
import { Table } from "./support/drive";
import { HOST_NAME, newKey } from "./support/ids";

// I39 (LLD 5 section 10.2, LLD 3 section 6.1; 5.12, #136): the pack setting is carried by createGame, stored in
// settings, materialised by startGame, and projected in the command response's view. A bad id is a typed rejection,
// and an adult game with the profanity filter on is created (the server does not pair the two).

const gamesOf = async (hostId: string): Promise<number> => (await db.collection("games").where("hostId", "==", hostId).get()).size;

test.each(["family", "adult"] as const)("%s: create, start and the command response view strict-parses with settings.pack", async (pack) => {
  const t = await Table.lobby(3, { settings: { pack } });
  const started = await t.host({ type: "startGame" } as Command);
  expect(started.outcome.kind).toBe("accepted");
  const raw = started.outcome.kind === "accepted" ? started.outcome.view : null;
  expect(raw).not.toBeNull();
  const parsed = GameViewSchema.safeParse(raw);
  expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
  if (!parsed.success) throw new Error("unreachable");
  if (parsed.data.kind !== "live") throw new Error("the host's startGame view is not live");
  expect(parsed.data.settings.pack).toBe(pack);

  // The aggregate stores the choice in settings, never as a top-level field, and startGame materialised that pack.
  const g = await t.state();
  expect(Object.hasOwn(g, "pack")).toBe(false);
  expect(g.settings.pack).toBe(pack);
  expect(g.pools.redReserve).toHaveLength(pack === "family" ? 150 : 210);
  expect(g.pools.greenDeck).toHaveLength(pack === "family" ? 120 : 160);
}, 60_000);

test("an invalid pack id is a typed INVALID_ARGUMENT rejection and writes no game", async () => {
  const hostId = `host-${crypto.randomUUID()}`;
  const result = await create({ hostId, hostName: HOST_NAME, idemKey: newKey(), settings: { pack: "teen" } });
  expect(result.outcome.kind).toBe("rejected");
  if (result.outcome.kind !== "rejected") throw new Error("unreachable");
  expect(result.outcome.rejection.code).toBe("INVALID_ARGUMENT");
  expect(await gamesOf(hostId)).toBe(0);
}, 60_000);

test("an adult game with profanity on is created and stored as adult", async () => {
  const hostId = `host-${crypto.randomUUID()}`;
  const result = await create({ hostId, hostName: HOST_NAME, idemKey: newKey(), settings: { pack: "adult", profanity: "on" } });
  if (result.outcome.kind !== "accepted") throw new Error(`createGame rejected: ${JSON.stringify(result.outcome)}`);
  const t = Table.attach(result.outcome.gameId, hostId);
  const g = await t.state();
  expect([g.settings.pack, g.settings.profanity]).toEqual(["adult", "on"]);
}, 60_000);
