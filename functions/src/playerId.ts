// The one player-id encoding (LLD 3 section 2.4, LLD 4 section 4.2): `p_` plus the first 40 bits of the id material as
// eight lower-case RFC 4648 base32 characters. Both the createGame host id (store/codes.ts) and the join seat id
// (identity/seat.ts) call this, so the two never drift.
import { PlayerIdSchema } from "@dc/contracts";
import type { PlayerId } from "@dc/contracts";

export const PLAYER_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** 5 bytes = 40 bits -> exactly 8 base32 chars (32 symbols divide 256, so no rejection). Big-endian packing. */
export function playerIdFromBytes(bytes: Uint8Array): PlayerId {
  let bits = 0n;
  for (let k = 0; k < 5; k += 1) bits = (bits << 8n) | BigInt(bytes[k] as number);
  let out = "p_";
  for (let k = 0; k < 8; k += 1) out += PLAYER_ID_ALPHABET[Number((bits >> BigInt(5 * (7 - k))) & 31n)];
  return PlayerIdSchema.parse(out);
}
