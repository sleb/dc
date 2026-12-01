import { describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { CONTRACT_V } from "@dc/contracts";
import { idemId } from "../../src/store/idem";
import { guestClient, spectatorSession } from "../host/support";
import { newRoomCode } from "../store/support/ids";
import {
  DAY,
  HOUR,
  APP_ORIGIN,
  authUserExists,
  createGame,
  db,
  expireRoomCode,
  gameDoc,
  hashFor,
  join,
  joinIdemDoc,
  keyHashFor,
  lobby,
  newKey,
  playerIdFor,
  recordSentinels,
  roomCodeDoc,
  seatDoc,
  seatSessionFromToken,
  secretFor,
  seedSeats,
  setDeleting,
  setPhase,
  uidFor,
} from "./support";

// J12-J20 (LLD 4 sections 4 and 8, section 12.2; ID4, ID6, ID10, ID14, ID19): the real joinGame/lobbyInfo callables over the
// Node bundle, with Auth, Firestore and the Functions emulator. The store harness seeds only crafted states the real join
// cannot produce (a full room, a finished phase).

const SENTINEL_KEY = "00000000-0000-4000-8000-000000000042";

describe("J12-J13 join", () => {
  test("J12 a join by code commits one seat and one joinIdem row, and the token signs in with ep 0", async () => {
    const c = await createGame();
    const key = newKey();
    const body = { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key } as const;
    const res = await join(guestClient(), body);
    if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
    const playerId = playerIdFor(c.gameId, key);
    const secret = secretFor(c.gameId, key);
    expect(res).toMatchObject({ ok: true, gameId: c.gameId, playerId, replay: false });
    expect(typeof res.version).toBe("number");
    expect(res.rejoinUrl).toBe(`${APP_ORIGIN}/g/${c.gameId}#k=${secret}`);

    const seat = await seatDoc(c.gameId, playerId).get();
    expect(seat.data()).toMatchObject({ uid: uidFor(c.gameId, key), secretHash: hashFor(c.gameId, key), epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: null });
    const joinRow = await joinIdemDoc(keyHashFor(key)).get();
    const row = joinRow.data() as { gameId: string; playerId: string; uid: string; createdAt: number; expiresAt: Timestamp };
    expect(row).toMatchObject({ gameId: c.gameId, playerId, uid: uidFor(c.gameId, key) });
    expect(row.expiresAt).toBeInstanceOf(Timestamp);
    expect(row.expiresAt.toMillis()).toBe(row.createdAt + 7 * DAY);

    // One commit: the aggregate, the seat, the joinIdem row and the new view share an update time.
    const view = await db.doc(`games/${c.gameId}/views/${uidFor(c.gameId, key)}`).get();
    expect(view.exists).toBe(true);
    const game = await gameDoc(c.gameId).get();
    expect(new Set([seat.updateTime!.toMillis(), joinRow.updateTime!.toMillis(), game.updateTime!.toMillis(), view.updateTime!.toMillis()]).size).toBe(1);

    const session = await seatSessionFromToken(res.customToken);
    expect(session.uid).toBe(uidFor(c.gameId, key));
    const token = await session.auth.currentUser?.getIdTokenResult();
    expect(token?.claims["ep"]).toBe(0);
    expect((token?.claims["firebase"] as { sign_in_provider?: string }).sign_in_provider).toBe("custom");
    expect(token?.claims["host"]).toBeUndefined();
    expect(token?.claims["gameId"]).toBeUndefined();
    expect(token?.claims["playerId"]).toBeUndefined();
    await recordSentinels([secret, res.customToken]);
  });

  test("J13 a join by gameId works with the room code released", async () => {
    const c = await createGame();
    await roomCodeDoc(c.roomCode).delete();
    const key = newKey();
    const res = await join(guestClient(), { target: { gameId: c.gameId }, displayName: "Player", idempotencyKey: key });
    expect(res).toMatchObject({ ok: true, gameId: c.gameId, playerId: playerIdFor(c.gameId, key), replay: false });
  });
});

describe("J14 join rejections", () => {
  const noSideEffects = async (gameId: string, key: string) => {
    const playerId = playerIdFor(gameId, key);
    expect((await seatDoc(gameId, playerId).get()).exists).toBe(false);
    expect((await joinIdemDoc(keyHashFor(key)).get()).exists).toBe(false);
    expect(await authUserExists(uidFor(gameId, key))).toBe(false);
  };

  test("NAME_TAKEN writes nothing and keeps the decision version", async () => {
    const c = await createGame("Host");
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Host", idempotencyKey: key });
    expect(res).toMatchObject({ ok: false, reason: "NAME_TAKEN" });
    if (res.ok) throw new Error("unreachable");
    expect(typeof res.version).toBe("number");
    expect(res.version).toBeGreaterThan(0);
    await noSideEffects(c.gameId, key);
  });

  test("ROOM_FULL at ten seated writes nothing", async () => {
    const c = await createGame();
    await seedSeats(c.gameId, 9);
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key });
    expect(res).toMatchObject({ ok: false, reason: "ROOM_FULL" });
    if (res.ok) throw new Error("unreachable");
    expect(res.version).toBeGreaterThan(0);
    await noSideEffects(c.gameId, key);
  });

  test("CONTENT_REJECTED for an over-long name writes nothing", async () => {
    const c = await createGame();
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "x".repeat(25), idempotencyKey: key });
    expect(res).toMatchObject({ ok: false, reason: "CONTENT_REJECTED", detail: "TOO_LONG" });
    await noSideEffects(c.gameId, key);
  });

  test("WRONG_PHASE in a finished game writes nothing", async () => {
    const c = await createGame();
    await setPhase(c.gameId, "FINISHED");
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key });
    expect(res).toMatchObject({ ok: false, reason: "WRONG_PHASE" });
    if (res.ok) throw new Error("unreachable");
    expect(res.version).toBeGreaterThan(0);
    await noSideEffects(c.gameId, key);
  });
});

describe("J15-J18 replay and race", () => {
  test("J15 a lost response replays with the same player, secret and replay true", async () => {
    const c = await createGame();
    const body = { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: SENTINEL_KEY } as const;
    const first = await join(guestClient(), body);
    if (!first.ok) throw new Error(`first join rejected: ${JSON.stringify(first)}`);
    const second = await join(guestClient(), body);
    expect(second).toMatchObject({ ok: true, gameId: c.gameId, playerId: first.playerId, rejoinUrl: first.rejoinUrl, replay: true });
    expect((await db.collection(`games/${c.gameId}/seats`).get()).size).toBe(1);
    expect((await db.collection("joinIdem").where("gameId", "==", c.gameId).get()).size).toBe(1);
    if (second.ok) await recordSentinels([secretFor(c.gameId, SENTINEL_KEY), second.customToken]);
  });

  test("J16 the same key recovers after the code expired, and after it was released; a new key does not", async () => {
    const expired = await createGame();
    const expiredKey = newKey();
    await join(guestClient(), { target: { code: expired.roomCode }, displayName: "Player", idempotencyKey: expiredKey });
    await expireRoomCode(expired.roomCode);
    expect(await join(guestClient(), { target: { code: expired.roomCode }, displayName: "Player", idempotencyKey: expiredKey })).toMatchObject({ ok: true, replay: true });
    expect(await join(guestClient(), { target: { code: expired.roomCode }, displayName: "Player", idempotencyKey: newKey() })).toMatchObject({ ok: false, reason: "NOT_FOUND" });

    const released = await createGame();
    const releasedKey = newKey();
    await join(guestClient(), { target: { code: released.roomCode }, displayName: "Player", idempotencyKey: releasedKey });
    await roomCodeDoc(released.roomCode).delete();
    expect(await join(guestClient(), { target: { code: released.roomCode }, displayName: "Player", idempotencyKey: releasedKey })).toMatchObject({ ok: true, replay: true });
    expect(await join(guestClient(), { target: { code: released.roomCode }, displayName: "Player", idempotencyKey: newKey() })).toMatchObject({ ok: false, reason: "NOT_FOUND" });

    // TTL is a sweep, not a boundary: a row older than 7 days must not replay, and it is not a miss (the seat exists).
    const stale = await createGame();
    const staleKey = newKey();
    await join(guestClient(), { target: { code: stale.roomCode }, displayName: "Player", idempotencyKey: staleKey });
    await joinIdemDoc(keyHashFor(staleKey)).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
    const staleReplay = await join(guestClient(), { target: { code: stale.roomCode }, displayName: "Player", idempotencyKey: staleKey });
    expect(staleReplay).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });
    if (staleReplay.ok) throw new Error("unreachable");
    expect("detail" in staleReplay).toBe(false);
  });

  test("J17 the first seat command stamps firstSignInAt, and the key replay then returns NOT_FOUND with no detail", async () => {
    const c = await createGame();
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key });
    if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
    const session = await seatSessionFromToken(res.customToken);
    await session.call("command", { v: CONTRACT_V, gameId: c.gameId, idempotencyKey: newKey(), type: "saveDraft", payload: { red: [], green: [] } });
    const playerId = playerIdFor(c.gameId, key);
    const stamped = (await seatDoc(c.gameId, playerId).get()).data() as { firstSignInAt: number };
    expect(typeof stamped.firstSignInAt).toBe("number");

    const replay = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key });
    expect(replay).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });
    if (replay.ok) throw new Error("unreachable");
    expect(typeof (replay as { sv: unknown }).sv).toBe("number");
    expect("detail" in replay).toBe(false);
    expect("customToken" in replay).toBe(false);
    expect((await seatDoc(c.gameId, playerId).get()).data()?.["firstSignInAt"]).toBe(stamped.firstSignInAt);
  });

  test("J18b a reused key with another game's live code is refused; its own code still replays", async () => {
    const a = await createGame();
    const key = newKey();
    const first = await join(guestClient(), { target: { code: a.roomCode }, displayName: "Player", idempotencyKey: key });
    if (!first.ok) throw new Error(`join rejected: ${JSON.stringify({ ok: false, reason: first.reason, version: first.version })}`);
    // A client bug reuses the key with game B's live code: never hand back A's seat and credentials.
    const b = await createGame();
    expect(await join(guestClient(), { target: { code: b.roomCode }, displayName: "Player", idempotencyKey: key })).toMatchObject({ ok: false, reason: "NOT_FOUND", version: 0 });
    expect((await seatDoc(b.gameId, playerIdFor(b.gameId, key)).get()).exists).toBe(false);
    // The key's own game still replays (the comparison refused only the mismatch).
    expect(await join(guestClient(), { target: { code: a.roomCode }, displayName: "Player", idempotencyKey: key })).toMatchObject({
      ok: true,
      gameId: a.gameId,
      playerId: first.playerId,
      replay: true,
    });
  });

  test("J18 two concurrent same-key joins make one seat and one joinIdem row with the same credentials", async () => {
    const c = await createGame();
    const key = newKey();
    const body = { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key } as const;
    const [a, b] = await Promise.all([join(guestClient(), body), join(guestClient(), body)]);
    // Never stringify a success arm here: it carries the custom token and `#k=` secret. The summary is assertion-shaped.
    const summary = (r: typeof a) => (r.ok ? { ok: true, playerId: r.playerId, replay: r.replay } : { ok: false, reason: r.reason, version: r.version });
    if (!a.ok || !b.ok) throw new Error(`race rejected: ${JSON.stringify([summary(a), summary(b)])}`);
    expect(a.playerId).toBe(b.playerId);
    expect(a.rejoinUrl).toBe(b.rejoinUrl);
    await recordSentinels([secretFor(c.gameId, key), a.customToken, b.customToken]);
    expect((await db.collection(`games/${c.gameId}/seats`).get()).size).toBe(1);
    expect((await db.collection("joinIdem").where("gameId", "==", c.gameId).get()).size).toBe(1);
  });
});

describe("J19 the key is a credential", () => {
  test("the raw key is in no document; joinIdem and the ledger ids derive from keyHash; expiresAt is a Timestamp", async () => {
    const c = await createGame();
    const key = newKey();
    const res = await join(guestClient(), { target: { code: c.roomCode }, displayName: "Player", idempotencyKey: key });
    if (!res.ok) throw new Error(`join rejected: ${JSON.stringify(res)}`);
    const keyHash = keyHashFor(key);
    const playerId = playerIdFor(c.gameId, key);
    const uid = uidFor(c.gameId, key);

    const joinRow = await joinIdemDoc(keyHash).get();
    expect(joinRow.exists).toBe(true);
    expect(joinRow.data()?.expiresAt).toBeInstanceOf(Timestamp);
    expect((await db.doc(`games/${c.gameId}/idem/${idemId({ kind: "user", uid }, keyHash)}`).get()).exists).toBe(true);

    const docs = [
      joinRow,
      await seatDoc(c.gameId, playerId).get(),
      await db.doc(`games/${c.gameId}/idem/${idemId({ kind: "user", uid }, keyHash)}`).get(),
      ...(await db.collection(`games/${c.gameId}/outbox`).get()).docs,
    ];
    for (const d of docs) expect(JSON.stringify(d.data() ?? {})).not.toContain(key);
    expect(JSON.stringify(joinRow.data())).not.toContain(key);
  });
});

describe("J20 lobbyInfo", () => {
  test("a joinable hit reports the seated count and never a game id", async () => {
    const c = await createGame();
    const byCode = await lobby(guestClient(), { code: c.roomCode });
    expect(byCode).toMatchObject({ ok: true, joinable: true, playerCount: 1 });
    expect("gameId" in byCode).toBe(false);
    const byId = await lobby(guestClient(), { gameId: c.gameId });
    expect(byId).toMatchObject({ ok: true, joinable: true, playerCount: 1 });
    expect("gameId" in byId).toBe(false);
  });

  test("unknown, malformed, expired, released, full, finished, ended and deleting are byte-identical bodies", async () => {
    const unknown = await lobby(guestClient(), { code: "ZZZZ" });
    const malformed = await lobby(guestClient(), { code: "abc" });

    const expiredGame = await createGame();
    await expireRoomCode(expiredGame.roomCode);
    const expired = await lobby(guestClient(), { code: expiredGame.roomCode });

    const releasedGame = await createGame();
    await roomCodeDoc(releasedGame.roomCode).delete();
    const released = await lobby(guestClient(), { code: releasedGame.roomCode });

    const fullGame = await createGame();
    await seedSeats(fullGame.gameId, 9);
    const full = await lobby(guestClient(), { code: fullGame.roomCode });

    const finishedGame = await createGame();
    await setPhase(finishedGame.gameId, "FINISHED");
    const finished = await lobby(guestClient(), { code: finishedGame.roomCode });

    const endedGame = await createGame();
    await setPhase(endedGame.gameId, "ENDED");
    const ended = await lobby(guestClient(), { code: endedGame.roomCode });

    const deletingGame = await createGame();
    await setDeleting(deletingGame.gameId, deletingGame.host.uid);
    const deleting = await lobby(guestClient(), { code: deletingGame.roomCode });

    for (const body of [unknown, malformed, expired, released, full, finished, ended, deleting]) {
      expect(body).toMatchObject({ ok: true, joinable: false });
      expect(typeof (body as { sv: unknown }).sv).toBe("number");
      expect(JSON.stringify(body)).toBe(JSON.stringify(unknown));
    }
    // The invite path ignores the code window: the expired game is still joinable by id.
    expect(await lobby(guestClient(), { gameId: expiredGame.gameId })).toMatchObject({ ok: true, joinable: true, playerCount: 1 });
  });

  test("the anonymous spectator can read the lobby", async () => {
    const c = await createGame();
    expect(await lobby(await spectatorSession(), { code: c.roomCode })).toMatchObject({ ok: true, joinable: true, playerCount: 1 });
  });
});
