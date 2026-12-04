import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { HttpsError } from "firebase-functions/v2/https";
import { derivePlayerId, deriveSecret, hashSecret, joinKeyHash, mintSeatToken, safeEqual, seatKeyFromText } from "./seat";

// J1-J3 (LLD 4 sections 2.2, 4.2 and 12.1; ID12): deterministic derivation, the hash, the base64 key contract and the one
// mint. The key here is an obvious 32-byte test value, not a secret.

const KEY = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
const GAME = "g".repeat(20);
const OTHER = "h".repeat(20);
const UUID = "123e4567-e89b-42d3-a456-426614174000";

const errOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe("J1 derivation", () => {
  test("playerId is p_ + 8 base32 chars and is deterministic", () => {
    const a = derivePlayerId(KEY, GAME, UUID);
    expect(a).toMatch(/^p_[a-z2-7]{8}$/);
    expect(derivePlayerId(KEY, GAME, UUID)).toBe(a);
    // The encoding is stable across the shared helper: this id is the same before and after the extraction.
    expect(a).toBe("p_wi2nx4zz");
  });

  test("playerId and secret differ across labels, games and keys", () => {
    expect(derivePlayerId(KEY, GAME, UUID)).not.toBe(derivePlayerId(KEY, OTHER, UUID));
    expect(derivePlayerId(KEY, GAME, UUID)).not.toBe(derivePlayerId(KEY, GAME, "223e4567-e89b-42d3-a456-426614174000"));
    const secret = deriveSecret(KEY, GAME, UUID);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(deriveSecret(KEY, GAME, UUID)).toBe(secret);
    expect(deriveSecret(KEY, OTHER, UUID)).not.toBe(secret);
    // The two labels are domain-separated: a player id is never a prefix of the secret's material in practice.
    expect(derivePlayerId(KEY, GAME, UUID).slice(2)).not.toBe(secret.slice(0, 8));
  });

  test("hashSecret is SHA-256 of the domain-separated value, base64url and game-bound", () => {
    const secret = deriveSecret(KEY, GAME, UUID);
    const expected = createHash("sha256").update(`dc-seat-v1\u0000${GAME}\u0000${secret}`).digest("base64url");
    expect(hashSecret(GAME, secret)).toBe(expected);
    expect(hashSecret(GAME, secret)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashSecret(OTHER, secret)).not.toBe(expected);
  });

  test("joinKeyHash is base64url sha256(idempotencyKey) and is 43 chars", () => {
    expect(joinKeyHash(UUID)).toBe(createHash("sha256").update(UUID).digest("base64url"));
    expect(joinKeyHash(UUID)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(joinKeyHash(UUID)).not.toContain("/");
    expect(joinKeyHash(UUID)).not.toContain("+");
  });

  test("safeEqual compares equal strings and refuses a length or value mismatch", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("J2 the derivation key", () => {
  test("a canonical 32-byte base64 value decodes to exactly 32 bytes; a trailing newline is trimmed", () => {
    const text = KEY.toString("base64");
    expect(text).toHaveLength(44);
    expect(seatKeyFromText(text).length).toBe(32);
    expect(seatKeyFromText(text).equals(KEY)).toBe(true);
    expect(seatKeyFromText(`${text}\n`).equals(KEY)).toBe(true);
  });

  test("empty, non-canonical, padded wrongly or wrong-length values fail closed", () => {
    const text = KEY.toString("base64");
    expect(() => seatKeyFromText("")).toThrow(/32/);
    expect(() => seatKeyFromText("not base64 !!")).toThrow(/32/);
    expect(() => seatKeyFromText(Buffer.from("too short").toString("base64"))).toThrow(/32/);
    expect(() => seatKeyFromText(Buffer.alloc(33, 1).toString("base64"))).toThrow(/32/);
    // A valid 32-byte prefix followed by junk, and a 44-char value with the padding replaced, are not canonical.
    expect(() => seatKeyFromText(`${text}AAAA`)).toThrow(/32/);
    expect(() => seatKeyFromText(`${text.slice(0, 43)}A`)).toThrow(/32/);
    expect(() => seatKeyFromText(`${text.slice(0, 42)}=A`)).toThrow(/32/);
  });
});

describe("J3 the one mint", () => {
  test("mintSeatToken passes exactly { ep } and returns the token", async () => {
    const calls: { uid: string; claims: unknown }[] = [];
    const auth = { createCustomToken: async (uid: string, claims: { ep: number }) => { calls.push({ uid, claims }); return "custom-token"; } };
    await expect(mintSeatToken("seat:g:p_abcdef27", 7, auth)).resolves.toBe("custom-token");
    expect(calls).toEqual([{ uid: "seat:g:p_abcdef27", claims: { ep: 7 } }]);
  });

  test("an Auth failure is unavailable; a programming error is rethrown for the wrapper's internal", async () => {
    const authFailure = { createCustomToken: async () => { throw Object.assign(new Error("IAM denied"), { code: "auth/insufficient-permission" }); } };
    expect(await errOf(mintSeatToken("seat:g:p_abcdef27", 0, authFailure))).toMatchObject({ code: "unavailable", message: "unavailable" });

    const alreadyHttp = new HttpsError("failed-precondition", "a-fixed-message");
    const http = { createCustomToken: async () => { throw alreadyHttp; } };
    expect(await errOf(mintSeatToken("seat:g:p_abcdef27", 0, http))).toBe(alreadyHttp);

    const bug = new TypeError("not an Auth error");
    const programming = { createCustomToken: async () => { throw bug; } };
    expect(await errOf(mintSeatToken("seat:g:p_abcdef27", 0, programming))).toBe(bug);
  });
});
