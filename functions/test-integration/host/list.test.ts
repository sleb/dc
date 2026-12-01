import { expect, test } from "bun:test";
import { CONTRACT_V, ListGamesByHostResponseSchema } from "@dc/contracts";
import type { Session } from "./support";
import { db, errorOf, hostSession } from "./support";

// H11 (LLD 5 sections 3.1 and 3.3): only the caller's games, newest first, `roomCode: null` once the code is released,
// `after`/`next` paging across a page boundary that contains a filtered `store.deleting` game, and `limit: 51` is
// invalid-argument. The states are patched with the Admin SDK (a released code and a deleting marker are not cheap to
// drive through the public flow here); the query and the row projection are the real ones.

const create = async (host: Session, name = "HOST-SENTINEL-list"): Promise<{ gameId: string; roomCode: string }> => {
  const res = (await host.call("createGame", { v: CONTRACT_V, idempotencyKey: crypto.randomUUID(), hostName: name })) as { ok: boolean; gameId: string; roomCode: string };
  if (!res.ok) throw new Error("createGame rejected");
  return { gameId: res.gameId, roomCode: res.roomCode };
};
const patch = async (gameId: string, data: Record<string, unknown>) => db.doc(`games/${gameId}`).update(data);
const list = async (host: Session, body: Record<string, unknown>) => ListGamesByHostResponseSchema.parse(await host.call("listGamesByHost", { v: CONTRACT_V, ...body }));

test("H11 only the caller's games, newest first, with a released code shown as null", async () => {
  const host = await hostSession();
  const other = await hostSession();
  const a = await create(host);
  const b = await create(host);
  const c = await create(host);
  await create(other);
  await patch(a.gameId, { createdAt: 1000 });
  await patch(b.gameId, { createdAt: 2000 });
  await patch(c.gameId, { createdAt: 3000 });
  // FINISHED releases the code (ST8); the game stays listed with roomCode null.
  await patch(c.gameId, { phase: "FINISHED" });
  await db.doc(`roomCodes/${c.roomCode}`).delete();

  const page = await list(host, {});
  expect(page.ok).toBe(true);
  if (!page.ok) throw new Error("unreachable");
  expect(page.games.map((g) => g.gameId)).toEqual([c.gameId, b.gameId, a.gameId]);
  expect(page.games[0]?.roomCode).toBeNull();
  expect(page.games[1]?.roomCode).toBe(b.roomCode);
  expect(page.games[2]?.roomCode).toBe(a.roomCode);
  expect(page.next).toBeNull();
});

test("H11 paging crosses a filtered deleting game without skipping or repeating", async () => {
  const host = await hostSession();
  const a = await create(host);
  const b = await create(host);
  const c = await create(host);
  await patch(a.gameId, { createdAt: 1000 });
  await patch(b.gameId, { createdAt: 2000 });
  await patch(c.gameId, { createdAt: 3000 });
  await patch(b.gameId, { "store.deleting": { at: 1, by: host.uid } });

  const first = await list(host, { limit: 2 });
  if (!first.ok) throw new Error("unreachable");
  expect(first.games.map((g) => g.gameId)).toEqual([c.gameId]);
  expect(first.next).toEqual({ createdAt: 2000, gameId: b.gameId });

  const second = await list(host, { limit: 2, after: first.next ?? undefined });
  if (!second.ok) throw new Error("unreachable");
  expect(second.games.map((g) => g.gameId)).toEqual([a.gameId]);
  expect(second.next).toBeNull();
});

test("H11 equal createdAt pages by document id without skipping or repeating", async () => {
  const host = await hostSession();
  const a = await create(host);
  const b = await create(host);
  const c = await create(host);
  for (const g of [a, b, c]) await patch(g.gameId, { createdAt: 2000 });

  const seen: string[] = [];
  let after: { createdAt: number; gameId: string } | undefined;
  for (let i = 0; i < 4; i += 1) {
    const page = await list(host, { limit: 1, ...(after === undefined ? {} : { after }) });
    if (!page.ok) throw new Error("unreachable");
    seen.push(...page.games.map((g) => g.gameId));
    if (page.next === null) break;
    after = page.next;
  }
  expect(seen).toHaveLength(3);
  expect(new Set(seen).size).toBe(3);
  expect(seen.sort()).toEqual([a.gameId, b.gameId, c.gameId].sort());
});

test("H11 playerCount counts seated players, not departed or removed records", async () => {
  const host = await hostSession();
  const a = await create(host);
  await patch(a.gameId, {
    players: [
      { id: "p_aaaaaaa1", uid: "seat:g1:p_aaaaaaa1", status: "writing" },
      { id: "p_aaaaaaa2", uid: "seat:g1:p_aaaaaaa2", status: "left" },
      { id: "p_aaaaaaa3", uid: "seat:g1:p_aaaaaaa3", status: "removed" },
      { id: "p_aaaaaaa4", uid: "seat:g1:p_aaaaaaa4", status: "active" },
    ],
  });
  const page = await list(host, {});
  if (!page.ok) throw new Error("unreachable");
  expect(page.games.find((g) => g.gameId === a.gameId)?.playerCount).toBe(2);
});

test("H11 limit 51 is invalid-argument, not a body", async () => {
  const host = await hostSession();
  const err = await errorOf(host.call("listGamesByHost", { v: CONTRACT_V, limit: 51 }));
  expect(err?.code).toBe("functions/invalid-argument");
});
