import { describe, expect, test } from "bun:test";
import type { Firestore } from "firebase-admin/firestore";
import type { GameId, PlayerId } from "@dc/contracts";
import { REGISTRY } from "./callable";
import type { Seat } from "./seatGuard";
import { defaultSeatGuard, liveSeats, rejectingGuards } from "./seatGuard";
// The entry registers `command`, the game-scoped spec V7 checks the default guard against.
await import("../index");

// V6 and V7 (LLD 4 section 2.2, ID2/ID3): the seat guard's refusal half as the real `defaultSeatGuard`. The fake
// Firestore records the `doc()` calls and exposes only `get()`, so a guard that stamped `firstSignInAt` (or read any
// document other than the seat) fails loudly instead of pretending the write happened. Minting, join replay, reissue,
// revocation and the stamp are #42; this file proves the six refusals and the live pass.

const GAME = "g".repeat(20) as GameId;
const OTHER = "h".repeat(20) as GameId;
const PLAYER = "p_abcdef27" as PlayerId;
const UID = `seat:${GAME}:${PLAYER}`;
const SEAT_PATH = `games/${GAME}/seats/${PLAYER}`;

const seat = (over: Partial<Seat> = {}): Seat => ({ kind: "seat", uid: UID, gameId: GAME, playerId: PLAYER, authTime: 1_000, ep: 0, ...over });
const REFUSAL = { name: "RejectionError", reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0 };

interface Fake { db: Firestore; paths: string[] }
/** A Firestore with one readable seat doc and no write surface: `get()` returns the frozen map. */
function fake(data: Record<string, unknown> | null): Fake {
  const frozen = data === null ? null : Object.freeze({ ...data });
  const paths: string[] = [];
  const db = {
    doc(path: string) {
      paths.push(path);
      return { get: async () => ({ data: () => frozen ?? undefined }) };
    },
  } as unknown as Firestore;
  return { db, paths };
}

const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe("V6 assertSeatLive refusals", () => {
  test("a seat bound to another game fails before any read (ID2)", async () => {
    const f = fake({ uid: UID, epoch: 0 });
    // The claimed game is `gameId`; the seat's token names OTHER. No document may be read.
    const e = await refusalOf(liveSeats.assertSeatLive(f.db, seat({ gameId: OTHER }), GAME, 2_000));
    // LLD 4's cross-game refusal is the bare NOT_AUTHORIZED (no `seat_revoked`: no seat of *this* game was involved).
    expect(e).toMatchObject({ name: "RejectionError", reason: "NOT_AUTHORIZED", version: 0 });
    expect((e as { detail?: unknown }).detail).toBeUndefined();
    expect(f.paths).toEqual([]);
  });

  test("a missing seat doc is a refusal", async () => {
    const f = fake(null);
    expect(await refusalOf(liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    expect(f.paths).toEqual([SEAT_PATH]);
  });

  test("a revoked seat is a refusal", async () => {
    const f = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: 1_500, firstSignInAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
  });

  test("a uid mismatch is a refusal (a recycled player id)", async () => {
    const f = fake({ uid: "someone-else", epoch: 0, notBefore: 0, revokedAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
  });

  test("ep one below the seat's epoch is a refusal; ep equal passes", async () => {
    const current = fake({ uid: UID, epoch: 1, notBefore: 0, revokedAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(current.db, seat({ ep: 0 }), GAME, 2_000))).toMatchObject(REFUSAL);
    const live = fake({ uid: UID, epoch: 1, notBefore: 0, revokedAt: null });
    expect(await liveSeats.assertSeatLive(live.db, seat({ ep: 1 }), GAME, 2_000)).toBeUndefined();
  });

  test("authTime equal to or one below notBefore is a refusal; strictly after passes (strict, second-granular)", async () => {
    const equal = fake({ uid: UID, epoch: 0, notBefore: 1_000, revokedAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(equal.db, seat({ authTime: 1_000 }), GAME, 2_000))).toMatchObject(REFUSAL);
    const before = fake({ uid: UID, epoch: 0, notBefore: 1_000, revokedAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(before.db, seat({ authTime: 999 }), GAME, 2_000))).toMatchObject(REFUSAL);
    const after = fake({ uid: UID, epoch: 0, notBefore: 1_000, revokedAt: null });
    expect(await liveSeats.assertSeatLive(after.db, seat({ authTime: 1_001 }), GAME, 2_000)).toBeUndefined();
  });

  test("an absent notBefore is 0, and a minimal {uid, epoch} doc is a live seat", async () => {
    const minimal = fake({ uid: UID, epoch: 0 });
    expect(await liveSeats.assertSeatLive(minimal.db, seat({ authTime: 1 }), GAME, 2_000)).toBeUndefined();
    // authTime 0 is not strictly after the absent notBefore's 0.
    expect(await refusalOf(liveSeats.assertSeatLive(minimal.db, seat({ authTime: 0 }), GAME, 2_000))).toMatchObject(REFUSAL);
  });

  test("a pass reads only the seat and writes nothing (firstSignInAt is #42)", async () => {
    const doc = Object.freeze({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: null });
    const f = fake(doc);
    expect(await liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000)).toBeUndefined();
    expect(f.paths).toEqual([SEAT_PATH]);
    // The frozen doc is unchanged; a guard that reloaded or stamped it would have thrown above.
    expect(doc.firstSignInAt).toBeNull();
  });
});

describe("V7 the default guard", () => {
  test("the spec default is the real guard, not the rejecting stub; the stub stays exported", () => {
    expect(defaultSeatGuard).toBe(liveSeats);
    expect(defaultSeatGuard).not.toBe(rejectingGuards);
    // Every game-scoped spec gets the real guard: a spec without its own override reads the default.
    for (const [name, entry] of REGISTRY) {
      if (entry.gameIdOf === undefined) continue;
      expect(name).toBe("command");
      expect(entry.seatGuard ?? defaultSeatGuard).toBe(defaultSeatGuard);
    }
  });

  test("rejectingGuards still refuses with the same body", async () => {
    expect(await refusalOf(rejectingGuards.assertSeatLive({} as Firestore, seat(), GAME, 0))).toMatchObject(REFUSAL);
  });
});
