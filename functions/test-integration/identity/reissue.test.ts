import { describe, expect, test } from "bun:test";
import { CommandResponseSchema, CONTRACT_V, ReissueRejoinLinkResponseSchema, RejoinResponseSchema, RejectionSchema } from "@dc/contracts";
import type { CommandResponse } from "@dc/contracts";
import { errorOf, guestClient, hostSession, spectatorSession } from "../host/support";
import type { Session } from "../host/support";
import {
  APP_ORIGIN,
  authAdmin,
  authUserExists,
  createGame,
  db,
  gameDoc,
  join,
  newKey,
  playerIdFor,
  recordSentinels,
  seatDoc,
  seatSessionFromToken,
  secretFor,
  seedCounter,
  uidFor,
} from "./support";

// V16-V19 (LLD 4 sections 6.1, 12.2, LLD 5 sections 3.1, 7.3; ID7, ID16, ID18): host reissue over HTTP. The old secret
// fails, the old session and every pre-reissue custom token are refused on their next command, the new secret works, the
// version and views are untouched, refresh tokens are revoked and the seat's push row is gone. Reissue works before the
// first sign-in. Refusals and the `reissue_uid` bucket are asserted.

const reissue = async (h: { call(name: string, data: unknown): Promise<unknown> }, gameId: string, playerId: string) =>
  ReissueRejoinLinkResponseSchema.parse(await h.call("reissueRejoinLink", { v: CONTRACT_V, gameId, playerId }));

const rejoin = async (h: { call(name: string, data: unknown): Promise<unknown> }, gameId: string, secret: string) =>
  RejoinResponseSchema.parse(await h.call("rejoin", { v: CONTRACT_V, gameId, secret }));

const secretOf = (url: string): string => {
  const i = url.indexOf("#k=");
  if (i < 0) throw new Error(`no secret in ${url}`);
  return url.slice(i + 3);
};

async function cmd(session: Session, gameId: string, type: string, payload: Record<string, unknown> = {}): Promise<CommandResponse> {
  return CommandResponseSchema.parse(await session.call("command", { v: CONTRACT_V, gameId, idempotencyKey: crypto.randomUUID(), type, payload }));
}

const seatRefusal = (body: CommandResponse) => {
  expect(body).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED", detail: "seat_revoked" });
};

async function gameWithSeat(): Promise<{ gameId: string; playerId: string; secret: string; token: string; host: Session; uid: string }> {
  const c = await createGame();
  const key = newKey();
  const res = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "Player", idempotencyKey: key });
  if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
  return { gameId: c.gameId, playerId: playerIdFor(c.gameId, key), secret: secretFor(c.gameId, key), token: res.customToken, host: c.host, uid: uidFor(c.gameId, key) };
}

describe("V16 reissue", () => {
  test("rotates the secret, kills the old session and every pre-reissue token, and leaves version and views alone", async () => {
    const g = await gameWithSeat();
    const oldSeat = await seatSessionFromToken(g.token);
    const unredeemed = await rejoin(guestClient(), g.gameId, g.secret); // a custom token minted before the reissue, never redeemed
    if (!unredeemed.ok) throw new Error("rejoin failed");

    await db.doc(`pushSubs/${g.uid}_${g.gameId}`).set({ uid: g.uid, gameId: g.gameId, devices: {} });
    const before = await Promise.all([gameDoc(g.gameId).get(), db.doc(`games/${g.gameId}/views/${g.uid}`).get()]);
    const beforeUser = await authAdmin.getUser(g.uid);
    const reissueAt = Math.floor(Date.now() / 1000);
    const res = await reissue(g.host, g.gameId, g.playerId);
    if (!res.ok) throw new Error(`reissue rejected: ${JSON.stringify(res)}`);
    expect(res.rejoinUrl.startsWith(`${APP_ORIGIN}/g/${g.gameId}#k=`)).toBe(true);
    // The Auth record carries no `tokensValidAfterTime` until a revoke writes one: the reissue's revoke is the first, and
    // its stamp cannot be older than the second the reissue ran in. (The emulator also leaves it unset at sign-in, so
    // "defined and not before" is the strongest comparison this record supports.)
    const afterUser = await authAdmin.getUser(g.uid);
    expect(beforeUser.tokensValidAfterTime).toBeUndefined();
    if (afterUser.tokensValidAfterTime === undefined) throw new Error("the reissue's revoke wrote no tokensValidAfterTime");
    expect(Date.parse(afterUser.tokensValidAfterTime)).toBeGreaterThanOrEqual(reissueAt * 1000);

    expect(await rejoin(guestClient(), g.gameId, g.secret)).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    seatRefusal(await cmd(oldSeat, g.gameId, "saveDraft", { red: [], green: [] }));

    const fromOldToken = await seatSessionFromToken(unredeemed.customToken);
    seatRefusal(await cmd(fromOldToken, g.gameId, "saveDraft", { red: [], green: [] }));

    const newSecret = secretOf(res.rejoinUrl);
    await recordSentinels([newSecret, res.rejoinUrl]);

    const after = await Promise.all([gameDoc(g.gameId).get(), db.doc(`games/${g.gameId}/views/${g.uid}`).get()]);
    expect(after[0]?.get("version")).toBe(before[0]?.get("version"));
    expect(after[1]?.updateTime?.toMillis()).toBe(before[1]?.updateTime?.toMillis());

    // The new secret mints a live session, not merely a signed-in one. The emulator keeps one `auth_time` per Auth user
    // (the first sign-in's), so redeeming the new token as the same user would replay the pre-reissue second and be
    // refused `seat_revoked` for the same reason the old token is. Delete the user (the demo's "retry after a second")
    // and sign in fresh, then assert the command is a domain answer, never a seat refusal.
    await Bun.sleep(2_100);
    await authAdmin.deleteUser(g.uid);
    const again = await rejoin(guestClient(), g.gameId, newSecret);
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("unreachable");
    const newSeat = await seatSessionFromToken(again.customToken);
    expect(await cmd(newSeat, g.gameId, "saveDraft", { red: [], green: [] })).toMatchObject({ ok: false, reason: "WRONG_PHASE" });

    expect((await seatDoc(g.gameId, g.playerId).get()).get("epoch")).toBe(1);
    expect((await seatDoc(g.gameId, g.playerId).get()).get("notBefore")).toBeGreaterThan(0);
    expect((await db.doc(`pushSubs/${g.uid}_${g.gameId}`).get()).exists).toBe(false);
  }, 60_000);

  test("reissue before the first sign-in has no Auth user to revoke and still returns a working link", async () => {
    const c = await createGame();
    const key = newKey();
    const res = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "Player", idempotencyKey: key });
    if (!res.ok) throw new Error("join failed");
    const uid = uidFor(c.gameId, key);
    expect(await authUserExists(uid)).toBe(false);
    const out = await reissue(c.host, c.gameId, playerIdFor(c.gameId, key));
    if (!out.ok) throw new Error(`reissue rejected: ${JSON.stringify(out)}`);
    expect(await rejoin(guestClient(), c.gameId, secretOf(out.rejoinUrl))).toMatchObject({ ok: true });
    expect(await authUserExists(uid)).toBe(false);
  });
});

describe("V18 the same-second boundary", () => {
  test("a session whose auth_time is not strictly after notBefore is seat_revoked; one a second later works", async () => {
    const g = await gameWithSeat();
    const session = await seatSessionFromToken(g.token);
    const out = await reissue(g.host, g.gameId, g.playerId);
    if (!out.ok) throw new Error("reissue failed");
    // Force the boundary: the next session's auth_time is the current second, and notBefore is set to it.
    const nowSec = Math.ceil(Date.now() / 1000);
    await seatDoc(g.gameId, g.playerId).update({ notBefore: nowSec });
    seatRefusal(await cmd(session, g.gameId, "saveDraft", { red: [], green: [] }));
    // The emulator keeps one `auth_time` per Auth user (the first sign-in), so a second sign-in of the same user would
    // replay the boundary. A fresh user is the client's "retry after a second": delete it and sign in again.
    await Bun.sleep(2_100);
    await authAdmin.deleteUser(g.uid);
    const fresh = await rejoin(guestClient(), g.gameId, secretOf(out.rejoinUrl));
    if (!fresh.ok) throw new Error("rejoin failed");
    const freshSession = await seatSessionFromToken(fresh.customToken);
    expect(await cmd(freshSession, g.gameId, "saveDraft", { red: [], green: [] })).toMatchObject({ ok: false, reason: "WRONG_PHASE" });
  }, 30_000);
});

describe("V19 reissue refusals", () => {
  test("a seat, a spectator and a second host are NOT_AUTHORIZED; a guest is unauthenticated", async () => {
    const g = await gameWithSeat();
    const seat = await seatSessionFromToken(g.token);
    const spec = await spectatorSession();
    expect(await reissue(seat, g.gameId, g.playerId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    expect(await reissue(spec, g.gameId, g.playerId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    const other = await hostSession();
    expect(await reissue(other, g.gameId, g.playerId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
    expect((await errorOf(guestClient().call("reissueRejoinLink", { v: CONTRACT_V, gameId: g.gameId, playerId: g.playerId })))?.code).toMatch(/unauthenticated$/);
  });

  test("an unknown player and a revoked seat are NOT_FOUND; a deleting game is NOT_AUTHORIZED", async () => {
    const g = await gameWithSeat();
    expect(await reissue(g.host, g.gameId, "p_zzzzzzzz")).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    await seatDoc(g.gameId, g.playerId).update({ revokedAt: Date.now(), secretHash: null });
    expect(await reissue(g.host, g.gameId, g.playerId)).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    await gameDoc(g.gameId).update({ store: { deleting: { at: Date.now(), by: g.host.uid } } });
    expect(await reissue(g.host, g.gameId, g.playerId)).toMatchObject({ ok: false, reason: "NOT_AUTHORIZED" });
  });

  test("the reissue bucket trips at N+1 for one host", async () => {
    const g = await gameWithSeat();
    await seedCounter("reissue_uid", g.host.uid, 30);
    const body = RejectionSchema.parse(await g.host.call("reissueRejoinLink", { v: CONTRACT_V, gameId: g.gameId, playerId: g.playerId }));
    expect(body).toMatchObject({ ok: false, reason: "RATE_LIMITED" });

    // The host pool is shared across suite files, so a tripped bucket must not follow the host into a later fixture.
    let next = await gameWithSeat();
    for (let i = 0; i < 24 && next.host.uid !== g.host.uid; i += 1) next = await gameWithSeat();
    expect(next.host.uid).toBe(g.host.uid);
    expect(await reissue(next.host, next.gameId, next.playerId)).toMatchObject({ ok: true });
  }, 60_000);
});
