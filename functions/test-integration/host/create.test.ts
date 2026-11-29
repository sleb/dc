import { expect, test } from "bun:test";
import { CONTRACT_V, CreateGameResponseSchema, RejectionSchema } from "@dc/contracts";
import { Timestamp } from "firebase-admin/firestore";
import { keyHash } from "../../src/api/hash";
import { EMULATOR_SECRETS } from "../../../scripts/write-emulator-secrets";
import { db, hostSession } from "./support";

// H10 (LLD 5 section 3.1, LLD 3 section 6.1): createGame accepted writes the six Store documents, the host's player is
// under `hostId`, the invite URL is `{APP_ORIGIN}/g/{gameId}`, the same key replays with the same ids, a bad name is a
// typed rejection body, and the two create buckets deny at N+1.

const APP_ORIGIN = "http://127.0.0.1:5002";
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

test("H10 create_uid and create_ip deny at N+1 with RATE_LIMITED and write no game", async () => {
  const host = await hostSession();
  const first = CreateGameResponseSchema.parse(await host.call("createGame", body(host)));
  expect(first.ok).toBe(true);

  const ws = Math.floor(Date.now() / HOUR) * HOUR;
  const counter = (kind: string, count: number) => ({ kind, windowStart: ws, count, lockedUntil: null, expiresAt: Timestamp.fromMillis(ws + 2 * HOUR) });

  // create_uid: the row's limit is 10.
  const uidRef = db.doc(`rateLimits/create_uid_${keyHash(EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT, "create_uid", host.uid)}`);
  await uidRef.set(counter("create_uid", 10));
  const limitedByUid = RejectionSchema.parse(await host.call("createGame", body(host)));
  expect(limitedByUid).toMatchObject({ reason: "RATE_LIMITED", version: 0 });
  expect(limitedByUid.retryAfterMs).toBeGreaterThan(0);

  // create_ip: the IP hash is the one this session's first call wrote (the counter doc carries only the hash).
  const ipDocs = (await db.collection("rateLimits").get()).docs.filter((d) => d.get("kind") === "create_ip");
  expect(ipDocs).toHaveLength(1);
  await ipDocs[0]!.ref.set(counter("create_ip", 30));
  const limitedByIp = RejectionSchema.parse(await host.call("createGame", body(host)));
  expect(limitedByIp).toMatchObject({ reason: "RATE_LIMITED", version: 0 });

  // Leave the shared IP counter clean for the next suite.
  await ipDocs[0]!.ref.delete();
  await uidRef.delete();
  expect(await gamesOf(host.uid)).toHaveLength(1);
});
