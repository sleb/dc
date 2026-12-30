import { describe, expect, test } from "bun:test";
import { CommandResponseSchema, CONTRACT_V, DeleteGameResponseSchema, RejectionSchema } from "@dc/contracts";
import { errorOf, guestClient, spectatorSession } from "../host/support";
import type { Session } from "../host/support";
import { authAdmin, authUserExists, createGame, db, gameDoc, join, newKey, playerIdFor, seatSessionFromToken, seedCounter, uidFor } from "./support";

// V21 (LLD 3 section 6.4, LLD 4 section 6.3, LLD 5 section 10.2; ID9, ID12, ID17): the deleteGame callable and the
// DEPLOYED `deletionRunner`. Phase 0 answers `{deleting:true}`; a repeat or absent game is NOT_FOUND (never
// `replay:true`); the cascade runs unaided, leaves nothing behind, deletes every seat Auth user (including a LOBBY
// leaver's tombstone) and leaves the host's own user intact.

const del = async (h: { call(name: string, data: unknown): Promise<unknown> }, gameId: string, key = crypto.randomUUID()) =>
  DeleteGameResponseSchema.parse(await h.call("deleteGame", { v: CONTRACT_V, gameId, idempotencyKey: key }));

const cmd = async (session: Session, gameId: string, type: string, payload: Record<string, unknown> = {}) =>
  CommandResponseSchema.parse(await session.call("command", { v: CONTRACT_V, gameId, idempotencyKey: crypto.randomUUID(), type, payload }));

async function waitDone(gameId: string, capMs: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const snap = await db.doc(`deletions/${gameId}`).get();
    if (snap.get("status") === "done") return;
    if (Date.now() - started > capMs) throw new Error(`deletionRunner did not finish ${gameId} within ${capMs} ms (status ${String(snap.get("status"))})`);
    await Bun.sleep(500);
  }
}

async function gameWithPlayers(): Promise<{ gameId: string; host: Session; aUid: string; bUid: string; bPlayer: string }> {
  const c = await createGame();
  const aKey = newKey();
  const a = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "A", idempotencyKey: aKey });
  if (!a.ok) throw new Error("join A failed");
  const bKey = newKey();
  const b = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "B", idempotencyKey: bKey });
  if (!b.ok) throw new Error("join B failed");
  const bSeat = await seatSessionFromToken(b.customToken);
  // B leaves in LOBBY: the player record goes, the seat row and a disabled tombstone stay (C-SEATS, ST16).
  expect((await cmd(bSeat, c.gameId, "leave", {})).ok).toBe(true);
  const started = Date.now();
  for (;;) {
    if (await authUserExists(uidFor(c.gameId, bKey))) {
      const u = await authAdmin.getUser(uidFor(c.gameId, bKey));
      if (u.disabled === true) break;
    }
    if (Date.now() - started > 30_000) throw new Error("the LOBBY leaver's tombstone was not created");
    await Bun.sleep(500);
  }
  return { gameId: c.gameId, host: c.host, aUid: uidFor(c.gameId, aKey), bUid: uidFor(c.gameId, bKey), bPlayer: playerIdFor(c.gameId, bKey) };
}

describe("V21 deleteGame", () => {
  test("answers deleting:true, refuses a repeat and an absent game as NOT_FOUND, and the cascade runs unaided", async () => {
    const g = await gameWithPlayers();
    // Seed the side rows the cascade must remove, plus a host deck and saves docs it must remove or keep as specified.
    await db.doc(`pushSubs/${g.aUid}_${g.gameId}`).set({ uid: g.aUid, gameId: g.gameId, devices: {} });
    const deckPath = `hosts/${g.host.uid}/decks/deck-1`;
    const deck = { name: "Deck", cards: ["DECK-SENTINEL"], createdAt: 1, updatedAt: 2 };
    await db.doc(deckPath).set(deck);
    await db.doc(`games/${g.gameId}/saves/${g.aUid}`).set({ cards: ["SAVE-SENTINEL"] });
    await db.doc(`games/${g.gameId}/saves/${g.host.uid}`).set({ cards: ["HOST-SAVE-SENTINEL"] });
    const key = crypto.randomUUID();
    const first = await del(g.host, g.gameId, key);
    expect(first).toEqual({ ok: true, deleting: true, sv: CONTRACT_V });
    // The same key again: `idemId` has no command type, so the store finds its own ledger row and replays it. A deleteGame
    // must answer NOT_FOUND like any repeat, never a 500.
    expect(await del(g.host, g.gameId, key)).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });
    expect(await del(g.host, g.gameId)).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });
    expect(await del(g.host, "z".repeat(20))).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });

    await waitDone(g.gameId, 60_000);
    expect((await gameDoc(g.gameId).get()).exists).toBe(false);
    const job = await db.doc(`deletions/${g.gameId}`).get();
    expect(job.get("status")).toBe("done");
    // Every collection the cascade owns is empty.
    for (const collection of ["views", "drafts", "seats", "outbox", "idem", "notifLog", "events", "rounds", "saves"]) {
      expect((await db.collection(`games/${g.gameId}/${collection}`).get()).size).toBe(0);
    }
    expect((await db.collection("joinIdem").where("gameId", "==", g.gameId).get()).size).toBe(0);
    expect((await db.collection("pushSubs").where("gameId", "==", g.gameId).get()).size).toBe(0);
    expect((await db.doc(deckPath).get()).data()).toEqual(deck);
    // Every seat user, including the LOBBY leaver's tombstone, is deleted; the host's own user survives.
    expect(await authUserExists(g.aUid)).toBe(false);
    expect(await authUserExists(g.bUid)).toBe(false);
    expect(await authUserExists(g.host.uid)).toBe(true);
  }, 120_000);

  test("a seat, a spectator and a guest are refused; a host session older than tokensValidAfterTime is NOT_AUTHORIZED", async () => {
    const g = await gameWithPlayers();
    const seat = await (async () => {
      const key = newKey();
      const res = await join(guestClient(), { target: { gameId: g.gameId }, displayName: "C", idempotencyKey: key });
      if (!res.ok) throw new Error("join C failed");
      return seatSessionFromToken(res.customToken);
    })();
    expect(await del(seat, g.gameId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    expect(await del(await spectatorSession(), g.gameId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    expect((await errorOf(guestClient().call("deleteGame", { v: CONTRACT_V, gameId: g.gameId, idempotencyKey: crypto.randomUUID() })))?.code).toMatch(/unauthenticated$/);

    // A host who signed out everywhere: the ID token was issued in an earlier second than tokensValidAfterTime (the
    // record has second granularity, so wait out the current second before revoking).
    await Bun.sleep(1_100);
    await g.host.call("signOutEverywhere", { v: CONTRACT_V });
    const refused = RejectionSchema.parse(await g.host.call("deleteGame", { v: CONTRACT_V, gameId: g.gameId, idempotencyKey: crypto.randomUUID() }));
    expect(refused).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    expect((await gameDoc(g.gameId).get()).get("store").deleting).toBeNull();
  }, 60_000);

  test("the delete bucket trips at N+1", async () => {
    const g = await gameWithPlayers();
    await seedCounter("delete_uid", g.host.uid, 30);
    expect(await del(g.host, g.gameId)).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
  }, 60_000);
});
