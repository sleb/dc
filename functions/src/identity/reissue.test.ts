import { describe, expect, test } from "bun:test";
import { RejectionError } from "../api/reject";
import { hashSecret } from "./seat";
import { reissueVerdict, rotationPatch } from "./reissue";

// V5 (LLD 4 section 6.1, section 12.1; ID7): the rotation patch and the refusal table as pure functions. The secret is
// random, never derived; the epoch increments so every pre-reissue token is refused on its next command; `notBefore` is
// the ceiling second (a session needs `auth_time > notBefore`).

const GAME = "g".repeat(20);
const PID = "p_abcdef27";

const game = (over: Record<string, unknown> = {}) => ({
  hostId: "host",
  phase: "LOBBY",
  players: [{ id: PID, status: "writing" }],
  store: { deleting: null },
  ...over,
}) as never;
const seat = (over: Record<string, unknown> = {}) => ({ uid: "seat:" + GAME + ":" + PID, revokedAt: null, ...over }) as never;

const reason = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof RejectionError ? `${e.reason}:${e.detail ?? ""}` : `other:${String(e)}`;
  }
};

describe("V5 rotationPatch", () => {
  test("hashes the fresh secret for this game, increments the epoch, and ceils notBefore to a second", () => {
    const p = rotationPatch(GAME, 1_700_000_000_123.4, "s".repeat(22));
    expect(p.secretHash).toBe(hashSecret(GAME, "s".repeat(22)));
    expect(p.epoch).toBe(1);
    expect(p.notBefore).toBe(Math.ceil(1_700_000_000_123.4 / 1000));
  });

  test("a secret at a whole second and one just after it", () => {
    expect(rotationPatch(GAME, 1_700_000_000_000, "x".repeat(22)).notBefore).toBe(1_700_000_000);
    expect(rotationPatch(GAME, 1_700_000_000_001, "x".repeat(22)).notBefore).toBe(1_700_000_001);
  });
});

describe("V5 reissueVerdict", () => {
  test("the host may rotate a live seated seat", () => {
    expect(reason(() => reissueVerdict(game(), seat(), PID, "host"))).toBeNull();
  });

  test("not the host and a deleting game are NOT_AUTHORIZED", () => {
    expect(reason(() => reissueVerdict(game(), seat(), PID, "other"))).toBe("NOT_AUTHORIZED:");
    expect(reason(() => reissueVerdict(game({ store: { deleting: { at: 1, by: "host" } } }), seat(), PID, "host"))).toBe("NOT_AUTHORIZED:");
  });

  test("an unknown player, a non-seated player and a missing/revoked seat are NOT_FOUND", () => {
    expect(reason(() => reissueVerdict(game({ players: [] }), seat(), PID, "host"))).toBe("NOT_FOUND:");
    expect(reason(() => reissueVerdict(game({ players: [{ id: PID, status: "left" }] }), seat(), PID, "host"))).toBe("NOT_FOUND:");
    expect(reason(() => reissueVerdict(game(), undefined, PID, "host"))).toBe("NOT_FOUND:");
    expect(reason(() => reissueVerdict(game(), seat({ revokedAt: 2 }), PID, "host"))).toBe("NOT_FOUND:");
  });
});
