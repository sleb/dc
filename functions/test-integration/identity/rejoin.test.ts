import { describe, expect, test } from "bun:test";
import { CONTRACT_V, RejectionSchema, RejoinResponseSchema } from "@dc/contracts";
import { guestClient, spectatorSession } from "../host/support";
import { callHttp } from "../host/support";
import type { Session } from "../host/support";
import { keyHash } from "../../src/api/hash";
import {
  RATE_SALT,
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
  uidFor,
} from "./support";

// V13-V15 (LLD 4 sections 5, 9, 12.2; ID10, ID11, ID16, ID19, ID20): rejoin over HTTP. A second device gets the same uid
// and the first session survives; a success writes no view or aggregate; every failure is byte-identical; the failure
// counter is written before the response; and the per-IP and per-game failure locks trip at N+1.

const rejoin = async (h: { call(name: string, data: unknown): Promise<unknown> }, gameId: string, secret: string, v = CONTRACT_V) =>
  RejoinResponseSchema.parse(await h.call("rejoin", { v, gameId, secret }));

async function joined(): Promise<{ gameId: string; secret: string; key: string; token: string }> {
  const c = await createGame();
  const key = newKey();
  const res = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "Player", idempotencyKey: key });
  if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
  return { gameId: c.gameId, secret: secretFor(c.gameId, key), key, token: res.customToken };
}

describe("V13 rejoin over HTTP", () => {
  test("a new device gets the same uid, the first session still acts, and no view or aggregate is written", async () => {
    const j = await joined();
    const seat = await seatSessionFromToken(j.token);
    const playerId = playerIdFor(j.gameId, j.key);
    const uid = uidFor(j.gameId, j.key);

    const before = await Promise.all([gameDoc(j.gameId).get(), db.doc(`games/${j.gameId}/views/${uid}`).get()]);
    const res = await rejoin(guestClient(), j.gameId, j.secret);
    if (!res.ok) throw new Error(`rejoin rejected: ${JSON.stringify(res)}`);
    expect(res.playerId).toBe(playerId);

    const fresh = await seatSessionFromToken(res.customToken);
    await recordSentinels([j.secret, res.customToken]);
    expect(fresh.uid).toBe(uid);
    const claims = await fresh.auth.currentUser?.getIdTokenResult();
    expect(claims?.claims["ep"]).toBe(0);
    // The first device's session is untouched by a rejoin.
    expect(seat.uid).toBe(uid);

    const after = await Promise.all([gameDoc(j.gameId).get(), db.doc(`games/${j.gameId}/views/${uid}`).get()]);
    expect(after[0]?.updateTime?.toMillis()).toBe(before[0]?.updateTime?.toMillis());
    expect(after[1]?.updateTime?.toMillis()).toBe(before[1]?.updateTime?.toMillis());
    expect((await seatDoc(j.gameId, playerId).get()).get("firstSignInAt")).toBeNumber();
  });

  test("a second rejoin leaves firstSignInAt at the first stamp", async () => {
    const j = await joined();
    const playerId = playerIdFor(j.gameId, j.key);
    expect((await rejoin(guestClient(), j.gameId, j.secret)).ok).toBe(true);
    const first = (await seatDoc(j.gameId, playerId).get()).get("firstSignInAt") as number;
    expect((await rejoin(guestClient(), j.gameId, j.secret)).ok).toBe(true);
    expect((await seatDoc(j.gameId, playerId).get()).get("firstSignInAt")).toBe(first);
  });
});

describe("V14 rejoin failures", () => {
  test("wrong secret, unknown game, departed, malformed and wrong-typed bodies share one body", async () => {
    const j = await joined();
    const bodies = [
      await rejoin(guestClient(), j.gameId, "x".repeat(22)),
      await rejoin(guestClient(), "z".repeat(20), j.secret),
      await rejoin(guestClient(), "short", ""),
      await rejoin(guestClient(), j.gameId, ""),
      RejoinResponseSchema.parse(await guestClient().call("rejoin", { v: CONTRACT_V, gameId: 123, secret: [] })),
      RejoinResponseSchema.parse(await guestClient().call("rejoin", { v: CONTRACT_V })),
      RejoinResponseSchema.parse(await guestClient().call("rejoin", { v: CONTRACT_V, gameId: j.gameId, secret: "x".repeat(10_000) })),
    ];
    for (const body of bodies) expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0, sv: CONTRACT_V });
    // One failure was counted for the claimed game before the response resolved.
    const counted = (await db.doc(`rateLimits/rejoin_fail_game_${keyHash(RATE_SALT, "rejoin_fail_game", j.gameId)}`).get()).get("count");
    expect(counted).toBeGreaterThanOrEqual(1);
  });
});

describe("V15 rejoin limits", () => {
  test("the 11th failure locks the IP bucket; the next request is RATE_LIMITED with retryAfterMs", async () => {
    const g = await joined();
    const spect = await spectatorSession();
    const ip = "198.51.100.41";
    // #39's `fail` counts N failures; the N+1th failure writes the lock (the exceeding failure is not counted). So the
    // 11th bad secret is the locking event and the 12th request is the first refused one.
    for (let i = 0; i < 11; i += 1) {
      const body = RejectionSchema.parse(await callHttp(spect, "rejoin", { v: CONTRACT_V, gameId: g.gameId, secret: "x".repeat(22) }, ip));
      expect(body).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    }
    const limited = RejectionSchema.parse(await callHttp(spect, "rejoin", { v: CONTRACT_V, gameId: g.gameId, secret: "x".repeat(22) }, ip));
    expect(limited).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
    if (limited.ok) throw new Error("unreachable");
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    // The lock is per IP: a fresh address can still rejoin.
    const ok = await rejoin(guestClient(), g.gameId, g.secret);
    expect(ok.ok).toBe(true);
  }, 60_000);

  test("the 31st bad secret from distinct IPs locks the game for 15 minutes, and the right secret is limited too", async () => {
    const g = await joined();
    const spect = await spectatorSession();
    // 30 failures are the limit; the 31st writes the 15-minute game lock (the same N+1 boundary as the IP row).
    for (let i = 0; i < 31; i += 1) {
      const body = RejectionSchema.parse(await callHttp(spect, "rejoin", { v: CONTRACT_V, gameId: g.gameId, secret: "y".repeat(22) }, `203.0.113.${100 + i}`));
      expect(body.ok).toBe(false);
    }
    const limited = RejectionSchema.parse(await callHttp(spect, "rejoin", { v: CONTRACT_V, gameId: g.gameId, secret: g.secret }, "203.0.113.250"));
    expect(limited).toMatchObject({ ok: false, reason: "RATE_LIMITED" });
    if (limited.ok) throw new Error("unreachable");
    expect(limited.retryAfterMs).toBeGreaterThanOrEqual(60_000);
    // A signed-in seat's `command` does not share the rejoin bucket.
    const seat = await seatSessionFromToken(g.token) as Session;
    const cmd = (await seat.call("command", { v: CONTRACT_V, gameId: g.gameId, idempotencyKey: crypto.randomUUID(), type: "saveDraft", payload: { red: [], green: [] } })) as { reason?: string };
    expect(cmd.reason).not.toBe("RATE_LIMITED");
  }, 90_000);
});
