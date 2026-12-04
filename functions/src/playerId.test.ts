import { describe, expect, test } from "bun:test";
import { PlayerIdSchema } from "@dc/contracts";
import { PLAYER_ID_ALPHABET, playerIdFromBytes } from "./playerId";

// The one player-id encoding (LLD 3 2.4, LLD 4 4.2): `p_` + the first 40 bits as 8 RFC 4648 base32 chars, big-endian.
describe("playerIdFromBytes", () => {
  test("uses the lower-case base32 alphabet", () => {
    expect(PLAYER_ID_ALPHABET).toBe("abcdefghijklmnopqrstuvwxyz234567");
  });

  test("packs five bytes big-endian into eight five-bit symbols", () => {
    expect(playerIdFromBytes(new Uint8Array([0, 0, 0, 0, 0]))).toBe("p_aaaaaaaa");
    expect(playerIdFromBytes(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]))).toBe("p_77777777");
    expect(playerIdFromBytes(new Uint8Array([0, 0, 0, 0, 1]))).toBe("p_aaaaaaab");
    expect(playerIdFromBytes(new Uint8Array([0, 0, 0, 0, 0x20]))).toBe("p_aaaaaaba");
  });

  test("returns a PlayerIdSchema-valid id", () => {
    const id = playerIdFromBytes(new Uint8Array([1, 2, 3, 4, 5]));
    expect(PlayerIdSchema.safeParse(id).success).toBe(true);
  });
});
