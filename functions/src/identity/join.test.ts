import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import type { Firestore } from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import { joinIdemLive, joinStart, replayJoin, resolveCode } from "./join";
import { deriveSecret, hashSecret, joinKeyHash } from "./seat";
import type { SeatDoc } from "./seat";

// J4/J5 (LLD 4 sections 4.4 and 8.1; ID6, ID14, ID19): the replay gate and the 72 h code window. Both run against a fake
// Firestore, so the cases that need a real Auth emulator stay in the integration suite.

const KEY = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
const GAME = "g".repeat(20);
const OTHER = "h".repeat(20);
const PLAYER = "p_abcdef27";
const UID = `seat:${GAME}:${PLAYER}`;
const UUID = "123e4567-e89b-42d3-a456-426614174000";
const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;
const SECRET = deriveSecret(KEY, GAME, UUID);
const ORIGIN = "https://app.test";

const seat = (over: Partial<SeatDoc> = {}): SeatDoc => ({
  uid: UID,
  secretHash: hashSecret(GAME, SECRET),
  createdAt: NOW,
  epoch: 0,
  notBefore: 0,
  revokedAt: null,
  firstSignInAt: null,
  ...over,
});
const game = (over: Record<string, unknown> = {}) => ({
  id: GAME,
  version: 3,
  phase: "LOBBY",
  players: [{ id: PLAYER, uid: UID, status: "writing" }],
  store: { deleting: null },
  ...over,
});

interface Fake { db: Firestore; reads: string[] }
function fakeDb(docs: Record<string, unknown>): Fake {
  const reads: string[] = [];
  const db = {
    doc(path: string) {
      return {
        path,
        get: async () => {
          reads.push(path);
          return { exists: path in docs, data: () => docs[path] };
        },
      };
    },
    async getAll(...refs: { path: string }[]) {
      for (const r of refs) reads.push(r.path);
      return refs.map((r) => ({ data: () => docs[r.path] }));
    },
  } as unknown as Firestore;
  return { db, reads };
}

const errOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);
const mint = async () => "custom-token";

describe("J4 replayJoin", () => {
  test("a live, never-signed-in seat gets a token, the same secret and replay true", async () => {
    const f = fakeDb({ [`games/${GAME}/seats/${PLAYER}`]: seat(), [`games/${GAME}`]: game() });
    const out = await replayJoin(f.db, GAME, PLAYER, UUID, KEY, ORIGIN, mint);
    expect(out).toMatchObject({ ok: true, gameId: GAME, playerId: PLAYER, customToken: "custom-token", version: 3, replay: true });
    if (!out.ok) throw new Error("unreachable");
    expect(out.rejoinUrl).toBe(`${ORIGIN}/g/${GAME}#k=${SECRET}`);
    expect(f.reads).toEqual([`games/${GAME}/seats/${PLAYER}`, `games/${GAME}`]);
  });

  test("after first sign-in the replay is NOT_FOUND with no detail", async () => {
    const f = fakeDb({ [`games/${GAME}/seats/${PLAYER}`]: seat({ firstSignInAt: 5 }), [`games/${GAME}`]: game() });
    expect(await replayJoin(f.db, GAME, PLAYER, UUID, KEY, ORIGIN, mint)).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
  });

  test("an absent firstSignInAt is refused (fail closed), not treated as never signed in", async () => {
    const { firstSignInAt: _omit, ...withoutStamp } = seat();
    const f = fakeDb({ [`games/${GAME}/seats/${PLAYER}`]: withoutStamp, [`games/${GAME}`]: game() });
    expect(await replayJoin(f.db, GAME, PLAYER, UUID, KEY, ORIGIN, mint)).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
  });

  test("a missing seat, missing game, deleting game or unseated player is NOT_FOUND with no detail", async () => {
    for (const docs of [
      { [`games/${GAME}`]: game() },
      { [`games/${GAME}/seats/${PLAYER}`]: seat() },
      { [`games/${GAME}/seats/${PLAYER}`]: seat(), [`games/${GAME}`]: game({ store: { deleting: { at: 1, by: "host" } } }) },
      { [`games/${GAME}/seats/${PLAYER}`]: seat(), [`games/${GAME}`]: game({ players: [{ id: PLAYER, uid: UID, status: "left" }] }) },
    ]) {
      expect(await replayJoin(fakeDb(docs).db, GAME, PLAYER, UUID, KEY, ORIGIN, mint)).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
    }
  });

  test("a partial game doc whose players is not an array is NOT_FOUND, not a TypeError", async () => {
    // A partly written or migrated aggregate must fail closed with the typed body, as `lobbyBody` already does.
    for (const players of [undefined, null, "nope", {}]) {
      const out = await replayJoin(fakeDb({ [`games/${GAME}/seats/${PLAYER}`]: seat(), [`games/${GAME}`]: game({ players }) }).db, GAME, PLAYER, UUID, KEY, ORIGIN, mint);
      expect(out).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
    }
  });

  test("a revoked, null-hash or rotated seat is NOT_FOUND seat_replaced", async () => {
    for (const s of [seat({ revokedAt: 5 }), seat({ secretHash: null }), seat({ secretHash: undefined as unknown as string }), seat({ secretHash: hashSecret(GAME, "another-secret") })]) {
      expect(await replayJoin(fakeDb({ [`games/${GAME}/seats/${PLAYER}`]: s, [`games/${GAME}`]: game() }).db, GAME, PLAYER, UUID, KEY, ORIGIN, mint)).toEqual({
        ok: false,
        reason: "NOT_FOUND",
        version: 0,
        detail: "seat_replaced",
      });
    }
  });
});

describe("J3 joinStart", () => {
  // The pre-commit stage: the `joinIdem` read before the code resolves, the code-target comparison and the bucket refunds.
  const IDEM = `joinIdem/${joinKeyHash(UUID)}`;
  const NOW2 = NOW;
  const opts = () => {
    const refunds: string[] = [];
    return { refunds, o: { now: NOW2, windowMs: 72 * HOUR, enabled: true, refund: async (kind: string) => void refunds.push(kind) } };
  };
  const prior = { gameId: GAME, playerId: PLAYER, uid: UID, createdAt: NOW, expiresAt: Timestamp.fromMillis(NOW + 7 * 24 * HOUR) };
  const code = (createdAt = NOW - HOUR, gameId = GAME) => ({ [`roomCodes/BCDF`]: { gameId, createdAt } });

  test("a code target replays its own game and refunds the lookup the wrapper charged", async () => {
    const { o, refunds } = opts();
    const out = await joinStart(fakeDb({ [IDEM]: prior, ...code() }).db, { code: "BCDF" }, UUID, o);
    expect(out).toEqual({ kind: "replay", gameId: GAME, playerId: PLAYER });
    expect(refunds).toEqual(["code_ip"]);
  });

  test("a still-live code naming another game is refused, never another game's seat", async () => {
    const { o, refunds } = opts();
    expect(await joinStart(fakeDb({ [IDEM]: prior, ...code(NOW - HOUR, OTHER) }).db, { code: "BCDF" }, UUID, o)).toEqual({ kind: "not_found" });
    expect(refunds).toEqual(["code_ip"]);
  });

  test("a code that no longer resolves (released or expired) still replays the key's own seat", async () => {
    for (const docs of [{ [IDEM]: prior }, { [IDEM]: prior, ...code(NOW - 73 * HOUR) }]) {
      const { o, refunds } = opts();
      expect(await joinStart(fakeDb(docs).db, { code: "BCDF" }, UUID, o)).toEqual({ kind: "replay", gameId: GAME, playerId: PLAYER });
      expect(refunds).toEqual(["code_ip"]);
    }
  });

  test("an invite target replays its own game, refuses another, and never refunds a code bucket", async () => {
    const own = opts();
    expect(await joinStart(fakeDb({ [IDEM]: prior }).db, { gameId: GAME }, UUID, own.o)).toEqual({ kind: "replay", gameId: GAME, playerId: PLAYER });
    expect(own.refunds).toEqual([]);
    const other = opts();
    expect(await joinStart(fakeDb({ [IDEM]: prior }).db, { gameId: OTHER }, UUID, other.o)).toEqual({ kind: "not_found" });
    expect(other.refunds).toEqual([]);
  });

  test("a key past its 7-day window is NOT_FOUND before any code lookup", async () => {
    const { o, refunds } = opts();
    const stale = { ...prior, expiresAt: Timestamp.fromMillis(NOW) };
    const f = fakeDb({ [IDEM]: stale, ...code() });
    expect(await joinStart(f.db, { code: "BCDF" }, UUID, o)).toEqual({ kind: "not_found" });
    // Only the joinIdem read: the expired key performs no code lookup.
    expect(f.reads).toEqual([IDEM]);
    expect(refunds).toEqual([]);
  });

  test("a fresh key joins the resolved code (refund on hit) or the claimed invite, and a miss is NOT_FOUND", async () => {
    const hit = opts();
    expect(await joinStart(fakeDb(code()).db, { code: "BCDF" }, UUID, hit.o)).toEqual({ kind: "join", gameId: GAME });
    expect(hit.refunds).toEqual(["code_ip"]);

    const miss = opts();
    expect(await joinStart(fakeDb({}).db, { code: "BCDF" }, UUID, miss.o)).toEqual({ kind: "not_found" });
    expect(miss.refunds).toEqual([]);

    const invite = opts();
    expect(await joinStart(fakeDb({}).db, { gameId: GAME }, UUID, invite.o)).toEqual({ kind: "join", gameId: GAME });
    expect(invite.refunds).toEqual([]);
  });

  test("the code kill switch spends nothing; a normal miss keeps its charge", async () => {
    // The wrapper charged code_ip before the handler. With CODE_LOOKUP_ENABLED=false no lookup happened, so the charge is
    // refunded; an operator incident must not keep a NAT locked out after the switch comes back on.
    const off = opts();
    expect(await joinStart(fakeDb(code()).db, { code: "BCDF" }, UUID, { ...off.o, enabled: false })).toEqual({ kind: "not_found" });
    expect(off.refunds).toEqual(["code_ip"]);

    const on = opts();
    expect(await joinStart(fakeDb({}).db, { code: "BCDF" }, UUID, on.o)).toEqual({ kind: "not_found" });
    expect(on.refunds).toEqual([]);
  });
});

describe("J5 resolveCode", () => {
  const codeDoc = (createdAt: number, gameId = GAME) => ({ [`roomCodes/BCDF`]: { gameId, createdAt } });
  test("a hit inside 72 h and exactly at 72 h resolves; 73 h does not", async () => {
    expect(await resolveCode(fakeDb(codeDoc(NOW - 71 * HOUR)).db, "BCDF", NOW, 72 * HOUR, true)).toBe(GAME);
    expect(await resolveCode(fakeDb(codeDoc(NOW - 72 * HOUR)).db, "BCDF", NOW, 72 * HOUR, true)).toBe(GAME);
    expect(await resolveCode(fakeDb(codeDoc(NOW - 73 * HOUR)).db, "BCDF", NOW, 72 * HOUR, true)).toBeNull();
  });

  test("a malformed code, a missing code and the kill switch are misses; the switch reads nothing", async () => {
    const malformed = fakeDb(codeDoc(NOW));
    expect(await resolveCode(malformed.db, "abc", NOW, 72 * HOUR, true)).toBeNull();
    expect(malformed.reads).toEqual([]);
    expect(await resolveCode(fakeDb({}).db, "BCDF", NOW, 72 * HOUR, true)).toBeNull();
    const off = fakeDb(codeDoc(NOW));
    expect(await resolveCode(off.db, "BCDF", NOW, 72 * HOUR, false)).toBeNull();
    expect(off.reads).toEqual([]);
  });

  test("the code is normalized by the store lookup", async () => {
    expect(await resolveCode(fakeDb(codeDoc(NOW)).db, " bcdf ", NOW, 72 * HOUR, true)).toBe(GAME);
  });
});

// The replay path logs `auth.join`; silence the logger in this suite so the unit output stays about assertions.
const spy = spyOn(logger, "write").mockImplementation(() => undefined);
afterAll(() => spy.mockRestore());

test("J4 joinIdemLive is strict at the 7-day boundary", () => {
  const prior = { expiresAt: Timestamp.fromMillis(NOW) };
  expect(joinIdemLive(prior, NOW)).toBe(false);
  expect(joinIdemLive(prior, NOW - 1)).toBe(true);
  expect(joinIdemLive({ expiresAt: Timestamp.fromMillis(NOW + 1) }, NOW)).toBe(true);
});
