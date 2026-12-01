// The seat's derivation key, deterministic ids, secret hash and the one custom-token mint (LLD 4 sections 2.2 and 4.2,
// LLD 0 section 7; #42). Everything here is pure except `seatKey()` (reads the secret at call time) and `mintSeatToken`
// (Admin Auth). 4.6's rejoin/reissue/revocation import these, so the boundary is stable.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import type { Timestamp } from "firebase-admin/firestore";
import { defineSecret } from "firebase-functions/params";
import { HttpsError } from "firebase-functions/v2/https";
import type { GameId, PlayerId, Uid } from "@dc/contracts";

/** 32 random bytes, stored base64-encoded as text (LLD 0 section 7); bound only to `joinGame`. */
export const SEAT_DERIVATION_KEY = defineSecret("SEAT_DERIVATION_KEY");

const PLAYER_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * The decoded key. The value must be canonical base64 of exactly 32 bytes: 44 chars, one `=` of padding, and a round trip
 * to the same text. A trailing newline from `openssl rand -base64 32` is trimmed; anything else is a deploy bug and fails
 * closed, as an unbound salt does (LLD 4 4.2, Q1).
 */
export function seatKeyFromText(raw: string): Buffer {
  const text = raw.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) throw new Error("SEAT_DERIVATION_KEY must be 32 base64-encoded bytes");
  const key = Buffer.from(text, "base64");
  if (key.length !== 32 || key.toString("base64") !== text) throw new Error("SEAT_DERIVATION_KEY must be 32 base64-encoded bytes");
  return key;
}

/** The key, read at call time and never at import (LLD 5 7.1's rule for every secret). */
export const seatKey = (): Buffer => seatKeyFromText(SEAT_DERIVATION_KEY.value());

const mac = (key: Buffer, label: string, gameId: GameId, idempotencyKey: string): Buffer =>
  createHmac("sha256", key).update(`${label}\u0000${gameId}\u0000${idempotencyKey}`).digest();

/** 5 bytes = 40 bits -> exactly 8 RFC 4648 base32 chars (32 symbols divide 256, so no rejection). */
function base32Lower(bytes: Uint8Array): string {
  let bits = 0n;
  for (let k = 0; k < 5; k += 1) bits = (bits << 8n) | BigInt(bytes[k] as number);
  let out = "";
  for (let k = 0; k < 8; k += 1) out += PLAYER_ID_ALPHABET[Number((bits >> BigInt(5 * (7 - k))) & 31n)];
  return out;
}

/** `p_` + 8 base32 chars, deterministic in `(key, gameId, idempotencyKey)`. */
export const derivePlayerId = (key: Buffer, gameId: GameId, idempotencyKey: string): PlayerId =>
  `p_${base32Lower(mac(key, "pid", gameId, idempotencyKey).subarray(0, 5))}`;

/** 128 bits -> 22 base64url chars (LLD 4 4.2). */
export const deriveSecret = (key: Buffer, gameId: GameId, idempotencyKey: string): string =>
  mac(key, "secret", gameId, idempotencyKey).subarray(0, 16).toString("base64url");

/** SHA-256 with domain separation and the game binding; the lookup key for 4.6's rejoin. */
export const hashSecret = (gameId: GameId, secret: string): string =>
  createHash("sha256").update(`dc-seat-v1\u0000${gameId}\u0000${secret}`).digest("base64url");

/** The only form of the join key that is stored or used as an id (K-C): base64url sha256(idempotencyKey). */
export const joinKeyHash = (idempotencyKey: string): string => createHash("sha256").update(idempotencyKey).digest("base64url");

/** Constant-time comparison of two base64url strings; a length mismatch is false, not a throw. */
export const safeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
};

/** The Auth seam `mintSeatToken` needs; production passes the Admin Auth instance at call time. */
export interface MintAuth {
  createCustomToken(uid: string, claims: { ep: number }): Promise<string>;
}

/**
 * The only `createCustomToken` in the codebase (ID12): exactly one developer claim, `ep`. An Auth failure is retryable
 * `unavailable` (LLD 4 4.4, LLD 5 6.5), never the wrapper's generic `internal`.
 */
export async function mintSeatToken(uid: Uid, epoch: number, auth: MintAuth = getAuth()): Promise<string> {
  try {
    return await auth.createCustomToken(uid, { ep: epoch });
  } catch (e) {
    // Only an Auth failure is retryable `unavailable` (LLD 4 4.4, LLD 5 6.5). A programming error must be `internal`,
    // not a permanently retryable body; `getAuth()` is outside the try, so an app-init failure is `internal` too.
    if (e instanceof HttpsError) throw e;
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === "string" && code.startsWith("auth/")) throw new HttpsError("unavailable", "unavailable");
    throw e;
  }
}

/** `games/{gameId}/seats/{playerId}` (LLD 4 4.4, LLD 3 2.3). Every writer writes every field explicitly. */
export interface SeatDoc {
  uid: Uid;
  /** Null only after revocation or while reissuing. */
  secretHash: string | null;
  createdAt: number;
  /** The seat epoch, carried as the token claim `ep` (K-B). */
  epoch: number;
  /** Seconds; a session needs `auth_time > notBefore` (strict). */
  notBefore: number;
  revokedAt: number | null;
  /** Null until the first seat call or rejoin; ends the join-key replay (K-C). */
  firstSignInAt: number | null;
}

/** `joinIdem/{keyHash}` (LLD 3 2.1, LLD 4 4.1): the recovery index and the sixth TTL group. */
export interface JoinIdemDoc {
  gameId: GameId;
  playerId: PlayerId;
  uid: Uid;
  createdAt: number;
  /** A `Timestamp` because Firestore TTL reads it (Q3). */
  expiresAt: Timestamp;
}
