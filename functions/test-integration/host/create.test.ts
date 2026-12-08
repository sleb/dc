import { expect, test } from "bun:test";
import { CONTRACT_V, CreateGameResponseSchema, RejectionSchema } from "@dc/contracts";
import { Timestamp } from "firebase-admin/firestore";
import { keyHash } from "../../src/api/hash";
import { EMULATOR_SECRETS } from "../../../scripts/write-emulator-secrets";
import { APP_ORIGIN, callHttp, db, errorOf, hostSession } from "./support";

// H10 (LLD 5 section 3.1, LLD 3 section 6.1): createGame accepted writes the six Store documents, the host's player is
// under `hostId`, the invite URL is `{APP_ORIGIN}/g/{gameId}`, the same key replays with the same ids, a bad name is a
// typed rejection body, and the two create buckets deny at N+1.

const HOUR = 60 * 60 * 1000;
const body = (host: { uid: string }, key = crypto.randomUUID(), hostName = "HOST-SENTINEL-create") => ({ v: CONTRACT_V, idempotencyKey: key, hostName });
const gamesOf = async (uid: string) => (await db.collection("games").where("hostId", "==", uid).get()).docs;

test("H10 createGame writes six documents, seats the host, builds the invite URL, and replays", async () => {
  const host = await hostSession();
  const input = body(host);
  const res = CreateGameResponseSchema.parse(await host.call("createGame", input));
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error("unreachable");
  expect(res.replay).toBe(false);
  expect(res.inviteUrl).toBe(`${APP_ORIGIN}/g/${res.gameId}`);
  expect(res.sv).toBe(CONTRACT_V);

  // The six Store documents of createGame (LLD 3 section 6.1).
  const game = await db.doc(`games/${res.gameId}`).get();
  expect(game.exists).toBe(true);
  expect((await db.doc(`games/${res.gameId}/events/1`).get()).exists).toBe(true);
  expect((await db.doc(`games/${res.gameId}/views/${host.uid}`).get()).exists).toBe(true);
  expect((await db.doc(`games/${res.gameId}/views/spectator`).get()).exists).toBe(true);
  expect((await db.doc(`roomCodes/${res.roomCode}`).get()).exists).toBe(true);
  const ledger = await db.collection(`hosts/${host.uid}/idem`).get();
  expect(ledger.size).toBe(1);

  const data = game.data() as { hostId: string; players: { uid: string; id: string }[]; phase: string };
  expect(data.hostId).toBe(host.uid);
  expect(data.players).toHaveLength(1);
  expect(data.players[0]?.uid).toBe(host.uid);
  expect(data.phase).toBe("LOBBY");

  // The same key replays the same ids and writes no second game.
  const replay = CreateGameResponseSchema.parse(await host.call("createGame", input));
  expect(replay).toMatchObject({ ok: true, gameId: res.gameId, roomCode: res.roomCode, replay: true });
  expect(await gamesOf(host.uid)).toHaveLength(1);
  expect((await db.collection(`hosts/${host.uid}/idem`).get()).size).toBe(1);
});

test("H10 a bad host name is a typed rejection body with a version", async () => {
  const host = await hostSession();
  const res = RejectionSchema.parse(await host.call("createGame", body(host, crypto.randomUUID(), "x".repeat(200))));
  expect(["CONTENT_REJECTED", "INVALID_ARGUMENT"]).toContain(res.reason);
  expect(res.version).toBeGreaterThanOrEqual(0);
});

test("H10 the real createGame carries settings.pack and rejects an unknown id as a shape failure before the handler", async () => {
  const host = await hostSession();
  const adult = CreateGameResponseSchema.parse(await host.call("createGame", { ...body(host), settings: { pack: "adult" } }));
  expect(adult.ok).toBe(true);
  if (!adult.ok) throw new Error("unreachable");
  const stored = (await db.doc(`games/${adult.gameId}`).get()).data() as { settings?: { pack?: string } };
  expect(stored.settings?.pack).toBe("adult");

  // A malformed `pack` fails CreateGameRequestSchema's shape gate: invalid-argument, no rejection body and no game.
  const before = await gamesOf(host.uid);
  const err = await errorOf(host.call("createGame", { ...body(host), settings: { pack: "teen" } }));
  expect(err?.code).toBe("functions/invalid-argument");
  expect(await gamesOf(host.uid)).toHaveLength(before.length);
});

test("H10 create_uid and create_ip deny at N+1 with RATE_LIMITED and write no game", async () => {
  const host = await hostSession();
  const ipHost = await hostSession();
  const ws = Math.floor(Date.now() / HOUR) * HOUR;
  const counter = (kind: string, count: number) => ({ kind, windowStart: ws, count, lockedUntil: null, expiresAt: Timestamp.fromMillis(ws + 2 * HOUR) });

  // create_uid: the row's limit is 10 (the SDK call has no X-Forwarded-For, which only skips the IP bucket).
  const first = CreateGameResponseSchema.parse(await host.call("createGame", body(host)));
  expect(first.ok).toBe(true);
  const uidRef = db.doc(`rateLimits/create_uid_${keyHash(EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT, "create_uid", host.uid)}`);
  await uidRef.set(counter("create_uid", 10));
  const limitedByUid = RejectionSchema.parse(await host.call("createGame", body(host)));
  expect(limitedByUid).toMatchObject({ reason: "RATE_LIMITED", version: 0 });
  expect(limitedByUid.retryAfterMs).toBeGreaterThan(0);

  // create_ip: a raw callable POST carries X-Forwarded-For, so the IP bucket resolves; its key is the salted hash of the
  // normalized address, never the address itself.
  const ip = "203.0.113.7";
  const allowed = CreateGameResponseSchema.parse(await callHttp(ipHost, "createGame", body(ipHost), ip));
  expect(allowed.ok).toBe(true);
  const ipHash = keyHash(EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT, "ip", ip);
  const ipRef = db.doc(`rateLimits/create_ip_${keyHash(EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT, "create_ip", ipHash)}`);
  expect((await ipRef.get()).exists).toBe(true);
  await ipRef.set(counter("create_ip", 30));
  const limitedByIp = RejectionSchema.parse(await callHttp(ipHost, "createGame", body(ipHost), ip));
  expect(limitedByIp).toMatchObject({ reason: "RATE_LIMITED", version: 0 });

  await ipRef.delete();
  await uidRef.delete();
  expect(await gamesOf(host.uid)).toHaveLength(1);
  expect(await gamesOf(ipHost.uid)).toHaveLength(1);
});
