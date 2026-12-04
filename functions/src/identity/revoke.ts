// Revocation and the identity outbox consumer (LLD 4 section 6.2, LLD 3 section 8; #43). A `PlayerLeft`/`PlayerRemoved`
// outbox row with `topic: "identity"` is handled by `handleIdentityRow`: it revokes the seat, disables the Auth user (or
// leaves a disabled tombstone for a player who never signed in) and revokes refresh tokens, then writes `processedAt` —
// the one field only this handler writes on identity rows (ID18). Every step is idempotent and the seat update comes
// first, so a crash at any boundary is safe to redeliver; a seat or row the cascade has already deleted is a completed
// no-op (Firestore NOT_FOUND on the write), never a retry. The trigger is at-least-once; M6's hourly redrive imports the
// exported handler and never calls `revokeSeat` directly.
import type { GameId, PlayerId, Uid } from "@dc/contracts";
import { seatUid } from "@dc/engine";
import { getAuth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { FN_RUNTIME, REGION } from "../api/callable";
import { db } from "../firebase";
import { log } from "../log";
import { outboxPath, seatPath } from "../store/refs";
import type { OutboxRow } from "../store/types";
import type { SeatDoc } from "./seat";

/** The two seat operations `revokeSeat` needs; a unit test records them without Firestore. */
export interface RevokeStore {
  getSeat(gameId: GameId, playerId: PlayerId): Promise<SeatDoc | undefined>;
  updateSeat(gameId: GameId, playerId: PlayerId, patch: { revokedAt: number; secretHash: null; notBefore: number }): Promise<void>;
}

/** The three Auth calls, in the order LLD 4 section 6.2 gives them. */
export interface RevokeAuth {
  updateUser(uid: Uid, props: { disabled: true }): Promise<unknown>;
  createUser(props: { uid: Uid; disabled: true }): Promise<unknown>;
  revokeRefreshTokens(uid: Uid): Promise<void>;
}

export const firestoreRevokeStore = (firestore: Firestore): RevokeStore => ({
  async getSeat(gameId, playerId) {
    const snap = await firestore.doc(seatPath(gameId, playerId)).get();
    return snap.exists ? (snap.data() as SeatDoc) : undefined;
  },
  async updateSeat(gameId, playerId, patch) {
    // The cascade's later stages delete `seats/*`; a delivery that loses that race has already completed its effect.
    try {
      await firestore.doc(seatPath(gameId, playerId)).update(patch);
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  },
});

/**
 * Firestore's NOT_FOUND for a write whose document is already gone. The Admin SDK throws a `GoogleError` (gRPC code 5,
 * message "5 NOT_FOUND: ..."); a wrapper may surface the `not-found` code string instead. Only this code is a no-op: any
 * other failure is still the delivery's failure and must retry (ID18).
 */
function isNotFound(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 5 || code === "5" || code === "not-found") return true;
  return e instanceof Error && /\bNOT_FOUND\b/.test(e.message);
}

/**
 * Revoke one seat. A missing seat doc is a no-op: the host's own seat has none (LLD 4 6.2). The uid must be exactly
 * `seat:{gameId}:{playerId}`; anything else is an invariant failure and nothing is touched. `revokedAt` keeps the first
 * stamp, so a redelivery does not move it.
 */
export async function revokeSeat(store: RevokeStore, auth: RevokeAuth, gameId: GameId, playerId: PlayerId, now: number): Promise<void> {
  const seat = await store.getSeat(gameId, playerId);
  if (seat === undefined) return;
  if (seat.uid !== seatUid(gameId, playerId)) throw new Error("revokeSeat invariant: the seat uid is not seat:{gameId}:{playerId}");
  const uid = seat.uid;
  await store.updateSeat(gameId, playerId, { revokedAt: seat.revokedAt ?? now, secretHash: null, notBefore: Math.ceil(now / 1000) });
  try {
    await auth.updateUser(uid, { disabled: true });
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code !== "auth/user-not-found") throw e;
    // Never signed in: leave a disabled tombstone so a still-live custom token cannot create an enabled user.
    await auth.createUser({ uid, disabled: true });
  }
  await auth.revokeRefreshTokens(uid);
  log({ event: "auth.revoke", gameId, playerId });
}

/** The two row operations `handleIdentityRow` needs. */
export interface RowStore {
  getRow(gameId: GameId, rowId: string): Promise<OutboxRow | undefined>;
  setProcessedAt(gameId: GameId, rowId: string, now: number): Promise<void>;
}

export interface IdentityRowDeps {
  revoke(gameId: GameId, playerId: PlayerId, now: number): Promise<void>;
}

export const firestoreRowStore = (firestore: Firestore): RowStore => ({
  async getRow(gameId, rowId) {
    const snap = await firestore.doc(outboxPath(gameId, rowId)).get();
    return snap.exists ? (snap.data() as OutboxRow) : undefined;
  },
  async setProcessedAt(gameId, rowId, now) {
    // `history` deletes `outbox/*`; a delivery after that is a completed no-op, not a forever-retrying failure.
    try {
      await firestore.doc(outboxPath(gameId, rowId)).update({ processedAt: now });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  },
});

/**
 * Work for ONE identity outbox row, idempotent (C-IDHANDOFF, ID18). A notify row, a missing row and an already-processed
 * row are no-ops; `PlayerLeft` and `PlayerRemoved` both revoke; `processedAt` is written after the effect so a crash
 * between them re-delivers rather than loses the revocation.
 */
export async function handleIdentityRow(store: RowStore, deps: IdentityRowDeps, gameId: GameId, rowId: string, now: number): Promise<void> {
  const row = await store.getRow(gameId, rowId);
  if (row === undefined || row.topic !== "identity" || row.processedAt !== null) return;
  if (row.event.t === "PlayerLeft" || row.event.t === "PlayerRemoved") await deps.revoke(gameId, row.event.playerId, now);
  await store.setProcessedAt(gameId, rowId, now);
}

const productionDeps = (): IdentityRowDeps => ({
  revoke: (gameId, playerId, now) => revokeSeat(firestoreRevokeStore(db()), getAuth(), gameId, playerId, now),
});

/**
 * The deployed trigger (LLD 3 section 6.4, LLD 4 section 6.2): at-least-once delivery, `retry: true`, `fn-runtime`. The
 * hourly redrive that sweeps rows this missed is M6's scheduler and calls `handleIdentityRow` itself.
 */
export const identityOutbox = onDocumentCreated(
  {
    document: "games/{gameId}/outbox/{rowId}",
    region: REGION,
    serviceAccount: FN_RUNTIME,
    retry: true,
    timeoutSeconds: 60,
  },
  async (event) => {
    const params = event.params as { gameId?: string; rowId?: string };
    if (params.gameId === undefined || params.rowId === undefined) throw new Error("identityOutbox: missing document params");
    const firestore = db();
    // The Store suites drive identity rows themselves through the emulator-only harness (#43); in the emulator only, a
    // harness-marked game is left to them. Production games never carry the marker.
    if (process.env["FUNCTIONS_EMULATOR"] === "true" && (await firestore.doc(`harnessGames/${params.gameId}`).get()).exists) return;
    await handleIdentityRow(firestoreRowStore(firestore), productionDeps(), params.gameId as GameId, params.rowId, Date.now());
  },
);
