// `reissueRejoinLink` (LLD 4 section 6.1, LLD 5 sections 3.1 and 3.3; #43): the host rotates a player's link. The rotation
// is one Firestore transaction that writes a fresh random secret, increments the seat's `epoch` (so every token minted
// before it carries a stale `ep`, K-B) and sets `notBefore = ceilToSecond(now)`; after it commits the callable revokes the
// seat's refresh tokens (tolerating a seat that never signed in) and clears the seat's push row. No Engine command, no
// version bump, no view write (PJ10). It is not idempotent by design: every call is a fresh link, the last one wins.
import { randomBytes } from "node:crypto";
import { ReissueRejoinLinkRequestSchema, ReissueRejoinLinkResponseSchema } from "@dc/contracts";
import type { GameId, PlayerId, ReissueRejoinLinkResponse, Uid } from "@dc/contracts";
import { seated } from "@dc/engine";
import type { Game } from "@dc/engine";
import { getAuth } from "firebase-admin/auth";
import { FieldValue } from "firebase-admin/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import type { Principal } from "../api/principal";
import { reject } from "../api/reject";
import { appOrigin } from "../config";
import { isDeleting } from "../store/predicates";
import { db } from "../firebase";
import { log } from "../log";
import { clearSeatPush } from "../notify/subs";
import { hashSecret } from "./seat";
import type { SeatDoc } from "./seat";

export type ReissueBody = HandlerBody<ReissueRejoinLinkResponse>;

/** The patch one rotation writes. `epoch` is the increment (the transaction passes it to `FieldValue.increment`). */
export interface RotationPatch {
  secretHash: string;
  epoch: number;
  /** Seconds; a session is accepted only when `auth_time > notBefore` (strict). */
  notBefore: number;
}

/** Pure (LLD 4 6.1): a game-bound hash of the fresh secret, one epoch, and the ceiling second. */
export function rotationPatch(gameId: GameId, now: number, secret: string): RotationPatch {
  return { secretHash: hashSecret(gameId, secret), epoch: 1, notBefore: Math.ceil(now / 1000) };
}

interface GameLike {
  hostId: string;
  players: { id: string; status: string }[];
  store?: { deleting?: unknown } | null;
}
interface SeatLike {
  revokedAt: number | null;
}

/**
 * The refusal table (LLD 4 6.1, LLD 5 3.1): only the game's host may rotate, and only for a seated live seat. A deleting
 * game is `NOT_AUTHORIZED` (the host cannot see it any more); an unknown or non-seated player and a missing/revoked seat
 * are `NOT_FOUND`. "Seated" is the Engine's derived set (LLD 1 3.2), never a copy here: `rejoin` and the guard accept
 * exactly the statuses it returns, so a future seated status cannot split them.
 */
export function reissueVerdict(game: GameLike | undefined, seat: SeatLike | undefined, playerId: PlayerId, hostUid: Uid): void {
  if (game === undefined || isDeleting(game) || game.hostId !== hostUid) throw reject("NOT_AUTHORIZED");
  const player = seated(game as unknown as Game).find((p) => p.id === playerId);
  if (player === undefined || seat === undefined || seat.revokedAt !== null) throw reject("NOT_FOUND");
}

/** `revokeRefreshTokens` on the seat's user; a seat that never signed in has no user, which is success (LLD 4 6.1). */
async function revokeRefreshTokens(uid: Uid): Promise<void> {
  try {
    await getAuth().revokeRefreshTokens(uid);
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== "auth/user-not-found") throw e;
  }
}

/** `?` so a unit test could inject one; the callable uses the real Auth. */
export interface ReissueSeams {
  revokeRefreshTokens(uid: Uid): Promise<void>;
  clearPush(gameId: GameId, uid: Uid): Promise<void>;
  newSecret(): string;
}

const productionSeams: ReissueSeams = {
  revokeRefreshTokens,
  clearPush: clearSeatPush,
  newSecret: () => randomBytes(16).toString("base64url"),
};

export const reissueLimits: LimitFn<{ v: number }> = ({ uid }) => [bucket("reissue_uid", uid)];

export async function reissue(firestore: Firestore, input: { gameId: GameId; playerId: PlayerId }, hostUid: Uid, now: number, seams: ReissueSeams = productionSeams): Promise<ReissueBody> {
  const gameRef = firestore.doc(`games/${input.gameId}`);
  const seatRef = firestore.doc(`games/${input.gameId}/seats/${input.playerId}`);
  const secret = seams.newSecret();
  const patch = rotationPatch(input.gameId, now, secret);
  const uid = await firestore.runTransaction(async (tx) => {
    const [g, s] = await tx.getAll(gameRef, seatRef);
    if (g === undefined || s === undefined) throw new Error("reissue: getAll returned fewer snapshots than refs");
    const game = g.exists ? (g.data() as GameLike) : undefined;
    const seat = s.exists ? (s.data() as SeatDoc) : undefined;
    reissueVerdict(game, seat, input.playerId, hostUid);
    if (seat === undefined) throw reject("NOT_FOUND");
    tx.update(seatRef, { secretHash: patch.secretHash, epoch: FieldValue.increment(patch.epoch), notBefore: patch.notBefore });
    return seat.uid;
  });
  await seams.revokeRefreshTokens(uid);
  await seams.clearPush(input.gameId, uid);
  log({ event: "auth.reissue", gameId: input.gameId, playerId: input.playerId });
  return { ok: true, rejoinUrl: `${appOrigin()}/g/${input.gameId}#k=${secret}` };
}

const hostUid = (p: Principal): Uid => {
  if (p.kind !== "host") throw reject("NOT_AUTHORIZED");
  return p.uid;
};

export const reissueRejoinLink = defineCallable({
  name: "reissueRejoinLink",
  input: ReissueRejoinLinkRequestSchema,
  output: ReissueRejoinLinkResponseSchema,
  allow: ["host"],
  limits: reissueLimits,
  runtime: RT.reissue,
  handler: async ({ input, principal, deps }): Promise<ReissueBody> => reissue(db(), input, hostUid(principal), deps.clock()),
});
