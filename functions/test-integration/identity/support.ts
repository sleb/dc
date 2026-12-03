// The identity suites' shared setup (LLD 4 sections 4 and 8, LLD 5 section 10.2; #42): the real host/createGame callable,
// guest/spectator sessions, a seat session from the join response's custom token, and the derived ids the assertions need.
// The key is the emulator dummy, never a real secret.
import { beforeAll } from "bun:test";
import { appendFile } from "node:fs/promises";
import { Timestamp } from "firebase-admin/firestore";
import { signInWithCustomToken } from "firebase/auth";
import { CONTRACT_V, CreateGameResponseSchema, JoinResponseSchema, LobbyResponseSchema } from "@dc/contracts";
import type { JoinResponse, LobbyResponse } from "@dc/contracts";
import { seatUid } from "@dc/engine";
import { keyHash } from "../../src/api/hash";
import { derivePlayerId, deriveSecret, hashSecret, joinKeyHash } from "../../src/identity/seat";
import { EMULATOR_SECRETS } from "../../../scripts/write-emulator-secrets";
import { pid } from "../store/support/ids";
import { run as harnessRun } from "../store/support/harness";
import { APP_ORIGIN, authAdmin, db, freshClient, hostSession, sessionOf } from "../host/support";
import type { Session } from "../host/support";

export { APP_ORIGIN, authAdmin, db, hostSession, sessionOf };

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
export const SEAT_KEY = Buffer.from(EMULATOR_SECRETS.SEAT_DERIVATION_KEY, "base64");
if (SEAT_KEY.length !== 32) throw new Error("the emulator SEAT_DERIVATION_KEY is not 32 bytes");
export const RATE_SALT = EMULATOR_SECRETS.RATE_LIMIT_HASH_SALT;

export const newKey = (): string => crypto.randomUUID();
export const playerIdFor = (gameId: string, key: string): string => derivePlayerId(SEAT_KEY, gameId, key);
export const secretFor = (gameId: string, key: string): string => deriveSecret(SEAT_KEY, gameId, key);
export const hashFor = (gameId: string, key: string): string => hashSecret(gameId, secretFor(gameId, key));
export const keyHashFor = (key: string): string => joinKeyHash(key);
export const uidFor = (gameId: string, key: string): string => seatUid(gameId, playerIdFor(gameId, key));

export interface Created {
  gameId: string;
  roomCode: string;
  inviteUrl: string;
  host: Session;
}

// `beforeEmailSent` fires on host sign-in in the emulator, so this suite spends `email_ip`: a small pool (12) stays under
// its 20/h cap. The pool is shared across suite files, so each createGame below resets the host's per-uid buckets: the
// directory creates more games than `create_uid` (10/h) allows, and a bucket one suite trips (`reissue_uid`, `delete_uid`)
// would otherwise refuse a later fixture until the hour turns over.
const HOST_POOL = 12;
const hosts: Session[] = [];
let nextHost = 0;
async function identityHost(): Promise<Session> {
  if (hosts.length === 0) for (let i = 0; i < HOST_POOL; i += 1) hosts.push(await hostSession());
  const host = hosts[nextHost % hosts.length];
  nextHost += 1;
  if (host === undefined) throw new Error("the identity host pool is empty");
  return host;
}

/** createGame through the real callable, so the join suites start from the production creation path. */
export async function createGame(hostName = "Host", settings?: Record<string, unknown>): Promise<Created> {
  const host = await identityHost();
  await Promise.all(["create_uid", "reissue_uid", "delete_uid"].map((kind) => counter(kind, host.uid).delete()));
  const res = CreateGameResponseSchema.parse(await host.call("createGame", { v: CONTRACT_V, idempotencyKey: newKey(), hostName, ...(settings === undefined ? {} : { settings }) }));
  if (!res.ok) throw new Error(`createGame rejected: ${JSON.stringify(res)}`);
  return { gameId: res.gameId, roomCode: res.roomCode, inviteUrl: res.inviteUrl, host };
}

export interface JoinBody {
  target: { code: string } | { gameId: string };
  displayName: string;
  idempotencyKey: string;
}

export async function join(session: { call(name: string, data: unknown): Promise<unknown> }, body: JoinBody): Promise<JoinResponse> {
  return JoinResponseSchema.parse(await session.call("joinGame", { v: CONTRACT_V, ...body }));
}

export async function lobby(session: { call(name: string, data: unknown): Promise<unknown> }, target: JoinBody["target"]): Promise<LobbyResponse> {
  return LobbyResponseSchema.parse(await session.call("lobbyInfo", { v: CONTRACT_V, target }));
}

/** A seat session from the join response's custom token (the client's `signInWithCustomToken` step). */
export async function seatSessionFromToken(token: string): Promise<Session> {
  const { auth, fns } = freshClient();
  const cred = await signInWithCustomToken(auth, token);
  return sessionOf(cred.user.uid, auth, fns);
}

/** Seed `n` seated players through the emulator-only store harness (crafted state, not a joinGame call). */
export async function seedSeats(gameId: string, n: number, start = 1): Promise<void> {
  for (let k = start; k < start + n; k += 1) {
    const playerId = pid(k);
    const out = await harnessRun({
      gameId,
      cmd: { type: "join", playerId, name: `Seat ${k}` },
      actor: { kind: "user", uid: seatUid(gameId, playerId) },
      idemKey: newKey(),
      extraWrites: { recipe: "testSeat", keyHash: newKey() },
    });
    if (out.outcome.kind !== "accepted") throw new Error(`seedSeats ${k}: ${JSON.stringify(out.outcome)}`);
  }
}

export const seatDoc = (gameId: string, playerId: string) => db.doc(`games/${gameId}/seats/${playerId}`);
export const joinIdemDoc = (keyHash: string) => db.doc(`joinIdem/${keyHash}`);
export const gameDoc = (gameId: string) => db.doc(`games/${gameId}`);
export const roomCodeDoc = (code: string) => db.doc(`roomCodes/${code}`);

/** Expire a room code at lookup without touching the game: the store applies no window, Identity does. */
export async function expireRoomCode(code: string, at = Date.now() - 73 * HOUR): Promise<void> {
  await roomCodeDoc(code).update({ createdAt: at });
}

export async function setPhase(gameId: string, phase: "FINISHED" | "ENDED"): Promise<void> {
  await gameDoc(gameId).update({ phase });
}

export async function setDeleting(gameId: string, by: string): Promise<void> {
  await gameDoc(gameId).update({ store: { deleting: { at: Date.now(), by } } });
}

export async function authUserExists(uid: string): Promise<boolean> {
  try {
    await authAdmin.getUser(uid);
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "auth/user-not-found") return false;
    throw e;
  }
}

/** The counter document a bucket writes, keyed exactly as `api/limits.ts` keys it. */
export function counter(kind: string, raw: string) {
  return db.doc(`rateLimits/${kind}_${keyHash(RATE_SALT, kind, raw)}`);
}

/** An IP bucket's key is the hash of the normalized address, then hashed again with the bucket kind. */
export function ipCounter(kind: string, ip: string) {
  return counter(kind, keyHash(RATE_SALT, "ip", ip));
}

export async function seedCounter(kind: string, raw: string, count: number): Promise<void> {
  const ws = Math.floor(Date.now() / HOUR) * HOUR;
  await counter(kind, raw).set({ kind, windowStart: ws, count, lockedUntil: null, expiresAt: Timestamp.fromMillis(ws + 2 * HOUR) });
}

export async function seedIpCounter(kind: string, ip: string, count: number): Promise<void> {
  const ws = Math.floor(Date.now() / HOUR) * HOUR;
  await ipCounter(kind, ip).set({ kind, windowStart: ws, count, lockedUntil: null, expiresAt: Timestamp.fromMillis(ws + 2 * HOUR) });
}

/** P19 hand-off: the values the harness must not find in any log line, written only when the wrapper sets the path. */
export async function recordSentinels(values: string[]): Promise<void> {
  const path = process.env["DC_SENTINEL_VALUES"];
  if (path === undefined || path === "") return;
  await appendFile(path, `${values.join("\n")}\n`, "utf8");
}

/** The identity buckets, cleared once per suite file so a prior file's counters cannot decide this one. */
const KINDS = ["code_ip", "code_code", "invite_ip", "join_ip", "join_game_code", "join_game_invite", "create_uid", "create_ip", "rejoin_fail_ip", "rejoin_fail_game", "reissue_uid", "spectate_ip", "delete_uid"] as const;
beforeAll(async () => {
  const snap = await db.collection("rateLimits").where("kind", "in", [...KINDS]).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
  // J15/J20 use a fixed idempotency key for a deterministic sentinel secret. Its `joinIdem` row is global, so a rerun
  // against the persistent harness would replay the previous run's game. Clear just that key's row for repeatability.
  await db.doc(`joinIdem/${joinKeyHash("00000000-0000-4000-8000-000000000042")}`).delete();
});
