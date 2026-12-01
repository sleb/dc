// Player join and the pre-join peek (LLD 4 sections 4 and 8, LLD 5 sections 3.1 and 3.3; #42). `joinGame` reads the
// `joinIdem` recovery index before it resolves a code, derives every random-looking value from `(key, gameId, idempotencyKey)`
// and writes the seat plus the index inside the join transaction, then mints the one custom token. `lobbyInfo` is a read:
// it never returns a game id and gives one body for every not-joinable reason.
import { MAX_SEATED, MAX_TOTAL_JOINS } from "@dc/contracts";
import type { GameId, JoinRequest, JoinResponse, LobbyRequest, LobbyResponse, PlayerId, Uid } from "@dc/contracts";
import { JoinRequestSchema, JoinResponseSchema, LobbyRequestSchema, LobbyResponseSchema } from "@dc/contracts";
import { seated, seatUid } from "@dc/engine";
import { Timestamp } from "firebase-admin/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import { reject } from "../api/reject";
import { CODE_LOOKUP_ENABLED, CODE_WINDOW_MS, appOrigin } from "../config";
import { db } from "../firebase";
import { log } from "../log";
import { findByRoomCode, IDEM_TTL_MS, runCommand } from "../store";
import { joinIdemPath, seatPath } from "../store/refs";
import type { GameDoc } from "../store/types";
import { derivePlayerId, deriveSecret, hashSecret, joinKeyHash, mintSeatToken, safeEqual, seatKey } from "./seat";
import type { JoinIdemDoc, SeatDoc } from "./seat";

export type JoinBody = HandlerBody<JoinResponse>;
export type LobbyBody = HandlerBody<LobbyResponse>;
export type Mint = (uid: Uid, epoch: number) => Promise<string>;

/** The join key is valid only inside its 7-day window; Firestore TTL is a sweep, not a boundary (LLD 4 4.4). */
export const joinIdemLive = (prior: Pick<JoinIdemDoc, "expiresAt">, now: number): boolean => prior.expiresAt.toMillis() > now;

const LIVE_PHASES: ReadonlySet<string> = new Set(["LOBBY", "WRITING", "PLAYING"]);

/**
 * `findByRoomCode` plus Identity's two rules (LLD 4 8.1, 8.3): the 72 h window and the kill switch. A malformed code is
 * a miss because the Store validates before reading; the switch reads nothing.
 */
export async function resolveCode(firestore: Firestore, code: string, now: number, windowMs: number, enabled: boolean): Promise<GameId | null> {
  if (!enabled) return null;
  const found = await findByRoomCode(firestore, code);
  if (found === null || now - found.createdAt > windowMs) return null;
  return found.gameId;
}

/** The uniform `lobbyInfo` body (LLD 4 8.2; ID10, ID14): seated count, both caps, never a game id. */
export function lobbyBody(data: Record<string, unknown> | undefined): LobbyBody {
  if (data === undefined) return { ok: true, joinable: false };
  const game = data as unknown as GameDoc;
  if (!Array.isArray(game.players)) return { ok: true, joinable: false };
  if ((game.store?.deleting ?? null) !== null) return { ok: true, joinable: false };
  if (!LIVE_PHASES.has(game.phase)) return { ok: true, joinable: false };
  const count = seated(game).length;
  if (count >= MAX_SEATED || game.totalJoins >= MAX_TOTAL_JOINS) return { ok: true, joinable: false };
  return { ok: true, joinable: true, playerCount: count };
}

export interface LobbyOptions {
  now: number;
  windowMs: number;
  enabled: boolean;
  refundCodeIp: () => Promise<void>;
  refundCodeCode: () => Promise<void>;
}

/** The lobby read, with the seams the unit table needs. A code hit refunds `code_ip`; the kill switch is `NOT_FOUND`. */
export async function lobbyInfoBody(firestore: Firestore, target: JoinRequest["target"], o: LobbyOptions): Promise<LobbyBody> {
  if ("code" in target) {
    if (!o.enabled) {
      // The wrapper charged both code buckets before the handler; the switch performed no lookup, so refund them.
      // An incident must not keep a NAT locked out (code_ip locks for an hour at 30).
      await o.refundCodeIp();
      await o.refundCodeCode();
      throw reject("NOT_FOUND");
    }
    const gameId = await resolveCode(firestore, target.code, o.now, o.windowMs, true);
    if (gameId === null) return { ok: true, joinable: false };
    await o.refundCodeIp();
    const snap = await firestore.doc(`games/${gameId}`).get();
    return lobbyBody(snap.exists ? snap.data() : undefined);
  }
  const snap = await firestore.doc(`games/${target.gameId}`).get();
  return lobbyBody(snap.exists ? snap.data() : undefined);
}

/**
 * The replay (LLD 4 4.4; K-C, ID19): credentials only while the seat has never been signed in, and never after a rotation
 * or revocation. The seat doc and the aggregate are the authority; the room code is not read. A partial aggregate (no
 * `players` array) is `NOT_FOUND`, the typed body, not the wrapper's `internal`.
 */
export async function replayJoin(
  firestore: Firestore,
  gameId: GameId,
  playerId: PlayerId,
  idempotencyKey: string,
  keyBytes: Buffer,
  origin: string,
  mint: Mint = mintSeatToken,
): Promise<JoinBody> {
  const snaps = await firestore.getAll(firestore.doc(seatPath(gameId, playerId)), firestore.doc(`games/${gameId}`));
  const seat = snaps[0]?.data() as SeatDoc | undefined;
  const game = snaps[1]?.data() as GameDoc | undefined;
  const players = Array.isArray(game?.players) ? game.players : [];
  const me = players.find((x) => x.id === playerId);
  if (seat === undefined || game === undefined || (game.store?.deleting ?? null) !== null || me === undefined || !seated(game).some((p) => p.id === playerId) || seat.firstSignInAt !== null) {
    return { ok: false, reason: "NOT_FOUND", version: 0 }; // no detail: the key no longer yields credentials
  }
  const secret = deriveSecret(keyBytes, gameId, idempotencyKey);
  const stored = seat.secretHash;
  // Fail closed like #40's guard: only a string is a live hash; null (revoked/reissuing) or a partial write is replaced.
  if (seat.revokedAt !== null || typeof stored !== "string" || !safeEqual(stored, hashSecret(gameId, secret))) {
    return { ok: false, reason: "NOT_FOUND", version: 0, detail: "seat_replaced" }; // reissued or revoked before first sign-in
  }
  const customToken = await mint(seat.uid, seat.epoch);
  log({ event: "auth.join", gameId, playerId, version: game.version, replay: true });
  return { ok: true, gameId, playerId, customToken, rejoinUrl: `${origin}/g/${gameId}#k=${secret}`, version: game.version, replay: true };
}

/** Step 4's join buckets (LLD 5 7.3): a code shares `code_ip`; an invite is keyed by the claimed game id. */
export const joinLimits: LimitFn<JoinRequest> = ({ input, ipHash }) =>
  "code" in input.target
    ? [bucket("code_ip", ipHash), bucket("join_ip", ipHash)]
    : [bucket("invite_ip", ipHash), bucket("join_ip", ipHash), bucket("join_game_invite", input.target.gameId)];

/** Step 4's lobby buckets: a code also counts per code; an invite only per IP. */
export const lobbyLimits: LimitFn<LobbyRequest> = ({ input, ipHash }) =>
  "code" in input.target ? [bucket("code_ip", ipHash), bucket("code_code", input.target.code)] : [bucket("invite_ip", ipHash)];

/** What `joinStart` decided before the commit: replay the key's seat, join a resolved game, or the uniform miss. */
export type JoinStart = { kind: "replay"; gameId: GameId; playerId: PlayerId } | { kind: "join"; gameId: GameId } | { kind: "not_found" };

export interface JoinStartOptions {
  now: number;
  windowMs: number;
  enabled: boolean;
  refund: (kind: string) => Promise<void>;
}

/**
 * The pre-commit stage of `joinGame` (LLD 4 4.4, 8.3; ID6, ID19): the `joinIdem` read before the code resolves, the
 * target check and the code buckets' accounting.
 */
export async function joinStart(firestore: Firestore, target: JoinRequest["target"], idempotencyKey: string, o: JoinStartOptions): Promise<JoinStart> {
  const prior = (await firestore.doc(joinIdemPath(joinKeyHash(idempotencyKey))).get()).data() as JoinIdemDoc | undefined;
  if (prior !== undefined) {
    if (!joinIdemLive(prior, o.now)) return { kind: "not_found" }; // the key no longer yields credentials
    if ("gameId" in target) {
      return target.gameId === prior.gameId ? { kind: "replay", gameId: prior.gameId, playerId: prior.playerId } : { kind: "not_found" };
    }
    // A code-target replay performed no lookup: refund the miss counter the wrapper charged (LLD 5 7.1's refund-on-hit).
    await o.refund("code_ip");
    // A reused key with a live code that names another game is a client bug, not this key's join: refuse rather than hand
    // back the earlier game's seat. A code that no longer resolves keeps the blind replay (it can expire or be released
    // inside the 7-day key window, and the seat is still the key's own).
    const live = await resolveCode(firestore, target.code, o.now, o.windowMs, o.enabled);
    if (live !== null && live !== prior.gameId) return { kind: "not_found" };
    return { kind: "replay", gameId: prior.gameId, playerId: prior.playerId };
  }
  if ("gameId" in target) return { kind: "join", gameId: target.gameId };
  const gameId = await resolveCode(firestore, target.code, o.now, o.windowMs, o.enabled);
  if (gameId === null) {
    // The kill switch performed no lookup; refund the charge so an incident does not lock a NAT out. A real miss keeps it.
    if (!o.enabled) await o.refund("code_ip");
    return { kind: "not_found" };
  }
  // The code was a hit: refund the miss counter (the per-game bucket is consumed by the handler once its key is known).
  await o.refund("code_ip");
  return { kind: "join", gameId };
}

export const joinGame = defineCallable({
  name: "joinGame",
  input: JoinRequestSchema,
  output: JoinResponseSchema,
  allow: ["guest", "spectator", "host", "seat"],
  limits: joinLimits,
  runtime: RT.join,
  handler: async ({ input, deps, limits }): Promise<JoinBody> => {
    const firestore = db();
    const now = deps.clock();
    const keyBytes = seatKey();
    const keyHash = joinKeyHash(input.idempotencyKey);
    // The recovery index is read BEFORE the code is resolved (K-C): a retry survives an expired or released code.
    const start = await joinStart(firestore, input.target, input.idempotencyKey, {
      now,
      windowMs: CODE_WINDOW_MS.value(),
      enabled: CODE_LOOKUP_ENABLED.value(),
      refund: (kind) => limits.refund(kind),
    });
    if (start.kind === "not_found") return { ok: false, reason: "NOT_FOUND", version: 0 };
    if (start.kind === "replay") return replayJoin(firestore, start.gameId, start.playerId, input.idempotencyKey, keyBytes, appOrigin());
    const { gameId } = start;
    if ("code" in input.target) {
      // The code was a hit: consume the per-game bucket now that its key is known.
      if (limits.consumeMore === undefined) throw new Error("joinGame: the wrapper did not provide consumeMore");
      await limits.consumeMore([bucket("join_game_code", gameId)]);
    }
    const playerId = derivePlayerId(keyBytes, gameId, input.idempotencyKey);
    const uid = seatUid(gameId, playerId);
    const secret = deriveSecret(keyBytes, gameId, input.idempotencyKey);
    const secretHash = hashSecret(gameId, secret);
    const out = await runCommand(firestore, deps, {
      gameId,
      cmd: { type: "join", playerId, name: input.displayName },
      actor: { kind: "user", uid },
      idemKey: keyHash,
      meta: { playerId },
      extraWrites: () => [
        {
          op: "create",
          path: seatPath(gameId, playerId),
          data: { uid, secretHash, createdAt: now, epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: null } satisfies SeatDoc,
        },
        {
          op: "create",
          path: joinIdemPath(keyHash),
          data: { gameId, playerId, uid, createdAt: now, expiresAt: Timestamp.fromMillis(now + IDEM_TTL_MS) } satisfies JoinIdemDoc,
        },
      ],
    });
    if (out.kind === "rejected") {
      return { ok: false, reason: out.rejection.code, version: out.version, ...(out.rejection.detail === undefined ? {} : { detail: out.rejection.detail }) };
    }
    if (out.kind === "deleting") return { ok: false, reason: "NOT_FOUND", version: 0 };
    if (out.replay) return replayJoin(firestore, gameId, playerId, input.idempotencyKey, keyBytes, appOrigin());
    const customToken = await mintSeatToken(uid, 0);
    log({ event: "auth.join", gameId, playerId, version: out.version });
    return { ok: true, gameId, playerId, customToken, rejoinUrl: `${appOrigin()}/g/${gameId}#k=${secret}`, version: out.version, replay: false };
  },
});

export const lobbyInfo = defineCallable({
  name: "lobbyInfo",
  input: LobbyRequestSchema,
  output: LobbyResponseSchema,
  allow: ["guest", "spectator", "host", "seat"],
  limits: lobbyLimits,
  runtime: RT.lobby,
  handler: async ({ input, deps, limits }): Promise<LobbyBody> =>
    lobbyInfoBody(db(), input.target, {
      now: deps.clock(),
      windowMs: CODE_WINDOW_MS.value(),
      enabled: CODE_LOOKUP_ENABLED.value(),
      refundCodeIp: () => limits.refund("code_ip"),
      refundCodeCode: () => limits.refund("code_code"),
    }),
});
