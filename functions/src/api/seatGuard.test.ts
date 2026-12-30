import { afterAll, describe, expect, spyOn, test } from "bun:test";
import type { Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import type { GameId, PlayerId } from "@dc/contracts";
import { guardFor, REGISTRY } from "./callable";
import type { Seat } from "./seatGuard";
import { defaultSeatGuard, liveSeats, rejectingGuards } from "./seatGuard";
// The entry registers `command`, the game-scoped spec V7 checks the default guard against.
await import("../index");

// V6 and V7 (LLD 4 section 2.2, ID2/ID3, ID19): the seat guard's refusal half and the one write it owns, the
// `firstSignInAt` stamp. The fake Firestore records the `doc()` calls and the `update()` payloads, so a guard that reads
// any other document or restamps is caught. Minting, join replay, reissue and revocation stay #42/4.6.

const GAME = "g".repeat(20) as GameId;
const OTHER = "h".repeat(20) as GameId;
const PLAYER = "p_abcdef27" as PlayerId;
const UID = `seat:${GAME}:${PLAYER}`;
const SEAT_PATH = `games/${GAME}/seats/${PLAYER}`;

const seat = (over: Partial<Seat> = {}): Seat => ({ kind: "seat", uid: UID, gameId: GAME, playerId: PLAYER, authTime: 1_000, ep: 0, ...over });
const REFUSAL = { name: "RejectionError", reason: "NOT_AUTHORIZED", detail: "seat_revoked", version: 0 };

interface Fake { db: Firestore; paths: string[]; updates: { path: string; data: Record<string, unknown> }[] }
/** A Firestore with one readable seat doc: `get()` returns the frozen map, `update()` records the stamp. */
function fake(data: Record<string, unknown> | null): Fake {
  const frozen = data === null ? null : Object.freeze({ ...data });
  const paths: string[] = [];
  const updates: { path: string; data: Record<string, unknown> }[] = [];
  const db = {
    doc(path: string) {
      paths.push(path);
      return {
        get: async () => ({ data: () => frozen ?? undefined }),
        update: async (d: Record<string, unknown>) => void updates.push({ path, data: d }),
      };
    },
  } as unknown as Firestore;
  return { db, paths, updates };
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

  test("a doc without revokedAt is a refusal: the field is required, not live-by-default", async () => {
    // A backfill or a partial #42 write that drops the field must not admit a seat (fail closed, as LLD 4 2.2's sketch).
    const absent = fake({ uid: UID, epoch: 0, notBefore: 0 });
    expect(await refusalOf(liveSeats.assertSeatLive(absent.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    const undefinedField = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: undefined });
    expect(await refusalOf(liveSeats.assertSeatLive(undefinedField.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    // A non-number (a `Timestamp`, say) is not null either: refuse rather than coerce.
    const stamp = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: { seconds: 1, nanoseconds: 0 } });
    expect(await refusalOf(liveSeats.assertSeatLive(stamp.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    // Only an explicit null passes.
    const live = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null });
    expect(await liveSeats.assertSeatLive(live.db, seat(), GAME, 2_000)).toBeUndefined();
  });

  test("a missing or non-number notBefore is a refusal: the field is required and seconds, never 0", async () => {
    const absent = fake({ uid: UID, epoch: 0, revokedAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(absent.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    const stamp = fake({ uid: UID, epoch: 0, revokedAt: null, notBefore: { seconds: 1, nanoseconds: 0 } });
    expect(await refusalOf(liveSeats.assertSeatLive(stamp.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    const zero = fake({ uid: UID, epoch: 0, revokedAt: null, notBefore: 0 });
    expect(await liveSeats.assertSeatLive(zero.db, seat({ authTime: 1 }), GAME, 2_000)).toBeUndefined();
  });

  test("a pass reads only the seat and stamps when firstSignInAt is null; a concurrent second call may move the stamp", async () => {
    const f = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: null });
    expect(await liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000)).toBeUndefined();
    expect(f.paths).toEqual([SEAT_PATH]);
    expect(f.updates).toEqual([{ path: SEAT_PATH, data: { firstSignInAt: 2_000 } }]);
    // A second first call that read null before the first write lands also stamps; the later value wins. Any non-null
    // value ends the replay window, so the race is benign (LLD 4 2.2).
    expect(await liveSeats.assertSeatLive(f.db, seat(), GAME, 3_000)).toBeUndefined();
    expect(f.updates).toEqual([{ path: SEAT_PATH, data: { firstSignInAt: 2_000 } }, { path: SEAT_PATH, data: { firstSignInAt: 3_000 } }]);
  });

  test("a pass leaves an absent firstSignInAt alone and never restamps a number (the replay refuses absent)", async () => {
    const absent = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null });
    expect(await liveSeats.assertSeatLive(absent.db, seat(), GAME, 2_000)).toBeUndefined();
    expect(absent.updates).toEqual([]);

    const stamped = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: 1_500 });
    expect(await liveSeats.assertSeatLive(stamped.db, seat(), GAME, 2_000)).toBeUndefined();
    expect(stamped.updates).toEqual([]);
  });

  test("a failed stamp is logged as seat.stamp.error and the seat is live either way", async () => {
    // The join key is a credential until the stamp lands (K-C, ID19), so a persistent write failure must be visible.
    // The call still succeeds: a seat read must not fail because its one bookkeeping write did.
    const written: Record<string, unknown>[] = [];
    const spy = spyOn(logger, "write").mockImplementation((entry) => void written.push({ ...entry }));
    try {
      const db = {
        doc: () => ({ get: async () => ({ data: () => ({ uid: UID, epoch: 0, notBefore: 0, revokedAt: null, firstSignInAt: null }) }), update: async () => { throw new Error("lost write"); } }),
      } as unknown as Firestore;
      expect(await liveSeats.assertSeatLive(db, seat(), GAME, 2_000)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(written.map((w) => w["event"])).toEqual(["seat.stamp.error"]);
    // Only the ids: no token, secret or seat document value (P19's rule for log lines).
    expect(Object.keys(written[0] ?? {}).sort()).toEqual(["event", "gameId", "message", "playerId", "severity"]);
    expect(written[0]).toMatchObject({ event: "seat.stamp.error", gameId: GAME, playerId: PLAYER });
  });

  test("a refusal never writes, even when firstSignInAt is null", async () => {
    const f = fake({ uid: UID, epoch: 0, notBefore: 0, revokedAt: 1_500, firstSignInAt: null });
    expect(await refusalOf(liveSeats.assertSeatLive(f.db, seat(), GAME, 2_000))).toMatchObject(REFUSAL);
    expect(f.updates).toEqual([]);
  });
});

describe("V7 the default guard", () => {
  test("the spec default is the real guard, not the rejecting stub; the stub stays exported", () => {
    expect(defaultSeatGuard).toBe(liveSeats);
    expect(defaultSeatGuard).not.toBe(rejectingGuards);
    // Every game-scoped spec gets the real guard: a spec without its own override reads the default.
    const scoped = [...REGISTRY].filter(([, entry]) => entry.gameIdOf !== undefined).map(([name]) => name).sort();
    expect(scoped).toEqual(["command", "saveCard", "startClaim"]);
    for (const [, entry] of REGISTRY) {
      if (entry.gameIdOf === undefined) continue;
      expect(entry.seatGuard ?? defaultSeatGuard).toBe(defaultSeatGuard);
    }
  });

  test("a game-scoped spec with no seatGuard resolves to the real guard and refuses a missing seat doc by reading it", async () => {
    const entry = REGISTRY.get("command");
    expect(entry).toBeDefined();
    // `command` declares no override, so the wrapper's own resolution binds the real guard for it.
    expect(entry?.seatGuard).toBeUndefined();
    expect(entry?.gameIdOf).toBeFunction();
    expect(guardFor({})).toBe(liveSeats);
    const gameId = entry!.gameIdOf!({ gameId: GAME } as never);
    expect(gameId).toBe(GAME);
    // Drive a seat through that resolution. A missing doc is a refusal *by a seat read*: an accept-all default passes and
    // `rejectingGuards` refuses without reading, so both are red here as well as in the emulator suite.
    const f = fake(null);
    expect(await refusalOf(guardFor({}).assertSeatLive(f.db, seat(), gameId, 2_000))).toMatchObject(REFUSAL);
    expect(f.paths).toEqual([SEAT_PATH]);
  });

  test("rejectingGuards still refuses with the same body", async () => {
    expect(await refusalOf(rejectingGuards.assertSeatLive({} as Firestore, seat(), GAME, 0))).toMatchObject(REFUSAL);
  });
});
