import { describe, expect, test } from "bun:test";
import { CommandResponseSchema, CONTRACT_V, RejoinResponseSchema } from "@dc/contracts";
import type { CommandResponse } from "@dc/contracts";
import { guestClient } from "../host/support";
import type { Session } from "../host/support";
import { authAdmin, createGame, db, gameDoc, join, newKey, playerIdFor, seatDoc, seatSessionFromToken, secretFor, uidFor } from "./support";

// V20 (LLD 4 section 6.2, section 12.2; ID8, ID18): removal end to end through the DEPLOYED `identityOutbox` trigger. The
// host's `removePlayer` writes an identity outbox row; the trigger revokes the seat, disables the Auth user (or leaves a
// disabled tombstone for a never-signed-in player) and revokes refresh tokens, so rejoin is NOT_FOUND and the old
// session's next command is `seat_revoked`. The host leaving their own seat touches no Auth user.

async function cmd(session: Session, gameId: string, type: string, payload: Record<string, unknown> = {}): Promise<CommandResponse> {
  return CommandResponseSchema.parse(await session.call("command", { v: CONTRACT_V, gameId, idempotencyKey: crypto.randomUUID(), type, payload }));
}

const rejoin = async (gameId: string, secret: string) =>
  RejoinResponseSchema.parse(await guestClient().call("rejoin", { v: CONTRACT_V, gameId, secret }));

/** Poll the deployed trigger: the identity row is processed and its seat has a revocation stamp. */
async function waitForIdentity(gameId: string, playerId: string, capMs: number): Promise<void> {
  const seat = seatDoc(gameId, playerId);
  const started = Date.now();
  for (;;) {
    const snap = await seat.get();
    const rows = await db.collection(`games/${gameId}/outbox`).where("topic", "==", "identity").get();
    const done = rows.docs.every((d) => d.get("processedAt") !== null);
    if (snap.get("revokedAt") !== null && done) return;
    if (Date.now() - started > capMs) throw new Error(`identityOutbox did not process ${gameId}/${playerId} within ${capMs} ms`);
    await Bun.sleep(500);
  }
}

async function gameWithSeat(signIn: boolean): Promise<{ gameId: string; playerId: string; secret: string; uid: string; host: Session; seat: Session | null }> {
  const c = await createGame();
  const key = newKey();
  const res = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "Player", idempotencyKey: key });
  if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
  const seat = signIn ? await seatSessionFromToken(res.customToken) : null;
  return { gameId: c.gameId, playerId: playerIdFor(c.gameId, key), secret: secretFor(c.gameId, key), uid: uidFor(c.gameId, key), host: c.host, seat };
}

describe("V20 removal end to end", () => {
  test("removePlayer -> identity row -> deployed trigger: revoked, disabled, rejoin NOT_FOUND, command seat_revoked", async () => {
    const g = await gameWithSeat(true);
    const removed = await cmd(g.host, g.gameId, "removePlayer", { playerId: g.playerId });
    expect(removed.ok).toBe(true);
    await waitForIdentity(g.gameId, g.playerId, 30_000);

    const seat = await seatDoc(g.gameId, g.playerId).get();
    expect(seat.get("revokedAt")).toBeNumber();
    expect(seat.get("secretHash")).toBeNull();
    expect((await authAdmin.getUser(g.uid)).disabled).toBe(true);
    expect(await rejoin(g.gameId, g.secret)).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    if (g.seat === null) throw new Error("unreachable");
    expect(await cmd(g.seat, g.gameId, "saveDraft", { red: [], green: [] })).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked" });
  }, 60_000);

  test("a never-signed-in removal leaves a disabled tombstone", async () => {
    const g = await gameWithSeat(false);
    expect((await cmd(g.host, g.gameId, "removePlayer", { playerId: g.playerId })).ok).toBe(true);
    await waitForIdentity(g.gameId, g.playerId, 30_000);
    const user = await authAdmin.getUser(g.uid);
    expect(user.disabled).toBe(true);
    expect(await rejoin(g.gameId, g.secret)).toMatchObject({ ok: false, reason: "NOT_FOUND" });
  }, 60_000);

  test("the host leaving their own seat has no Auth side effects", async () => {
    const g = await gameWithSeat(true);
    const before = await authAdmin.getUser(g.host.uid);
    expect((await cmd(g.host, g.gameId, "leave", {})).ok).toBe(true);
    // The host has no seats doc: wait for the row to be processed, then prove the host user is untouched.
    const started = Date.now();
    for (;;) {
      const rows = await db.collection(`games/${g.gameId}/outbox`).where("topic", "==", "identity").get();
      if (rows.docs.length > 0 && rows.docs.every((d) => d.get("processedAt") !== null)) break;
      if (Date.now() - started > 30_000) throw new Error("identityOutbox did not process the host leave");
      await Bun.sleep(500);
    }
    const after = await authAdmin.getUser(g.host.uid);
    expect(after.disabled ?? false).toBe(before.disabled ?? false);
    expect(after.tokensValidAfterTime).toBe(before.tokensValidAfterTime);
    expect((await gameDoc(g.gameId).get()).exists).toBe(true);
  }, 60_000);
});
