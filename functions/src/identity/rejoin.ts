// `rejoin` (LLD 4 section 5, LLD 5 sections 3.1 and 3.3; #43): the new-device seat recovery. The link carries only
// `gameId` and the secret; the seat is found by the hash inside that game, never by a name. Every failure is the same
// `NOT_FOUND` body with `version: 0` (ID10), the failure counter is awaited before the response (ID11, ID20), the mint
// carries the seat's `epoch` as `ep`, and the post-mint re-read discards a token if a reissue or revocation committed
// during the mint (ID16). It stamps `firstSignInAt` only when it is literally null (K-C, ID19).
import { GameIdSchema, RejoinRequestSchema, RejoinResponseSchema } from "@dc/contracts";
import type { GameId, PlayerId, RejoinRequest, RejoinResponse, Uid } from "@dc/contracts";
import { seated } from "@dc/engine";
import type { Firestore } from "firebase-admin/firestore";
import { defineCallable, RT } from "../api/callable";
import type { HandlerBody } from "../api/callable";
import { bucket } from "../api/limits";
import type { LimitFn } from "../api/limits";
import { db } from "../firebase";
import { log } from "../log";
import { isDeleting } from "../store/predicates";
import { gamePath, seatPath, seatsCollectionPath } from "../store/refs";
import type { GameDoc } from "../store/types";
import { hashSecret, mintSeatToken, safeEqual } from "./seat";
import type { SeatDoc } from "./seat";
import type { Mint } from "./join";

export type RejoinBody = HandlerBody<RejoinResponse>;

/** 22 base64url characters: the shape of a derived join secret and of a reissue's 16 random bytes. */
const SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
/** The claimed values are sliced before they key a counter, so no request can write an unbounded document id. */
const CLAIM_MAX = 64;

/**
 * The reads `rejoinBody` needs, split out so the uniform-failure table is a unit test rather than an emulator run. A
 * production `RejoinStore` is two point reads, one indexed query and at most one update; nothing writes the aggregate or
 * a view (PJ10).
 */
export interface RejoinStore {
  findByHash(gameId: GameId, hash: string): Promise<{ playerId: PlayerId; seat: SeatDoc } | null>;
  getGame(gameId: GameId): Promise<GameDoc | undefined>;
  getSeat(gameId: GameId, playerId: PlayerId): Promise<SeatDoc | undefined>;
  stampFirstSignIn(gameId: GameId, playerId: PlayerId, now: number): Promise<void>;
}

export const firestoreRejoinStore = (firestore: Firestore): RejoinStore => ({
  async findByHash(gameId, hash) {
    const q = await firestore.collection(seatsCollectionPath(gameId)).where("secretHash", "==", hash).limit(1).get();
    const doc = q.docs[0];
    if (doc === undefined) return null;
    return { playerId: doc.id as PlayerId, seat: doc.data() as SeatDoc };
  },
  async getGame(gameId) {
    const snap = await firestore.doc(gamePath(gameId)).get();
    return snap.exists ? (snap.data() as GameDoc) : undefined;
  },
  async getSeat(gameId, playerId) {
    const snap = await firestore.doc(seatPath(gameId, playerId)).get();
    return snap.exists ? (snap.data() as SeatDoc) : undefined;
  },
  async stampFirstSignIn(gameId, playerId, now) {
    await firestore.doc(seatPath(gameId, playerId)).update({ firstSignInAt: now });
  },
});

export interface RejoinOptions {
  now: number;
  /** The one mint (ID12); injected so the post-mint race has a seam. */
  mint: Mint;
  /** The failure-counted handle: `rejoin_fail_ip` and `rejoin_fail_game` are both written before the answer resolves. */
  fail: (kind: string) => Promise<void>;
}

const NOT_FOUND: RejoinBody = { ok: false, reason: "NOT_FOUND", version: 0 };

/**
 * The handler body. A malformed `gameId`/`secret` is the same `NOT_FOUND` as a wrong one and still counts two failures,
 * because the wire schema cannot refuse it (a non-object body has no `v` and is `CLIENT_OUTDATED` at the gate).
 */
export async function rejoinBody(store: RejoinStore, input: Pick<RejoinRequest, "gameId" | "secret">, o: RejoinOptions): Promise<RejoinBody> {
  const notFound = async (): Promise<RejoinBody> => {
    await o.fail("rejoin_fail_ip");
    await o.fail("rejoin_fail_game");
    return NOT_FOUND;
  };
  const { gameId, secret } = input;
  if (!GameIdSchema.safeParse(gameId).success || !SECRET_RE.test(secret)) return notFound();
  const hash = hashSecret(gameId, secret);

  const found = await store.findByHash(gameId as GameId, hash);
  if (found === null || found.seat.revokedAt !== null || found.seat.secretHash === null || !safeEqual(found.seat.secretHash, hash)) return notFound();
  const { playerId, seat } = found;

  // Defense in depth: the seat must still belong to a seated player of a game that is not being deleted.
  const game = await store.getGame(gameId as GameId);
  const me = game?.players.find((p) => p.id === playerId);
  if (game === undefined || isDeleting(game) || me === undefined || me.uid !== seat.uid || !seated(game).some((p) => p.id === playerId)) {
    return notFound();
  }

  const customToken = await o.mint(seat.uid as Uid, seat.epoch);

  // ID16: a reissue or revocation can commit between the lookup and the mint. Re-read the seat; if the hash, the epoch or
  // the revocation changed, discard the token. A rotation after this read is covered by K-B: the token carries the old
  // `ep`, so the seat guard refuses every session from it.
  const again = await store.getSeat(gameId as GameId, playerId);
  if (again === undefined || again.revokedAt !== null || again.secretHash === null || !safeEqual(again.secretHash, hash) || again.epoch !== seat.epoch) {
    return notFound();
  }
  if (again.firstSignInAt === null) await store.stampFirstSignIn(gameId as GameId, playerId, o.now);
  log({ event: "auth.rejoin", gameId, playerId });
  return { ok: true, playerId, customToken };
}

/**
 * The two failure-counted buckets (LLD 4 section 9, LLD 5 section 7.3). Both key on the claimed values — the game id
 * string and the hashed IP — so a failure for an unknown game is counted and looks like any other (`rejoin_fail_ip` N+1
 * locks for an hour; `rejoin_fail_game` at 30 for 15 minutes, the accepted DoS of section 5).
 */
export const rejoinLimits: LimitFn<RejoinRequest> = ({ input, ipHash }) => [
  bucket("rejoin_fail_ip", ipHash),
  bucket("rejoin_fail_game", typeof input.gameId === "string" ? input.gameId.slice(0, CLAIM_MAX) : null),
];

export const rejoin = defineCallable({
  name: "rejoin",
  input: RejoinRequestSchema,
  output: RejoinResponseSchema,
  allow: ["guest", "spectator", "host", "seat"],
  // No `gameIdOf`: a rejoin has no seat session yet and its uniform failure must not become the guard's refusal.
  limits: rejoinLimits,
  runtime: RT.rejoin,
  handler: async ({ input, deps, limits }): Promise<RejoinBody> =>
    rejoinBody(firestoreRejoinStore(db()), input, { now: deps.clock(), mint: mintSeatToken, fail: (kind) => limits.fail(kind) }),
});
