import { describe, expect, test } from "bun:test";
import { RejoinRequestSchema } from "@dc/contracts";
import type { GameDoc } from "../store/types";
import { BUCKETS } from "../api/limits";
import type { LimitSpec } from "../api/limits";
import { hashSecret } from "./seat";
import type { SeatDoc } from "./seat";
import { rejoinBody, rejoinLimits } from "./rejoin";
import type { RejoinStore } from "./rejoin";

// V1-V4 (LLD 4 section 5, section 12.1; ID10, ID11, ID15, ID16, ID19, ID20): the pure half of `rejoin`. One uniform
// NOT_FOUND body for every failure, the failure counter awaited before the response, the mint carrying the seat epoch,
// the post-mint re-read that discards a rotated token, and the `firstSignInAt` stamp only when it is literally null.

const GAME = "g".repeat(20);
const OTHER = "h".repeat(20);
const PID = "p_abcdef27";
const UID = `seat:${GAME}:${PID}`;
const SECRET = "a".repeat(22);
const HASH = hashSecret(GAME, "a".repeat(22));

const seat = (over: Partial<SeatDoc> = {}): SeatDoc => ({
  uid: UID,
  secretHash: HASH,
  createdAt: 1,
  epoch: 0,
  notBefore: 0,
  revokedAt: null,
  firstSignInAt: null,
  ...over,
});

const game = (over: Partial<GameDoc> = {}): GameDoc => ({
  id: GAME,
  version: 3,
  hostId: "host",
  phase: "LOBBY",
  players: [{ id: PID, uid: UID, status: "writing" }],
  store: { schema: 1, viewsRev: 1, updatedAt: 1, deleting: null },
  ...over,
} as unknown as GameDoc);

interface Calls { minted: { uid: string; ep: number }[]; failed: string[]; stamped: number[] }

function store(over: { row?: { playerId: string; seat: SeatDoc } | null; game?: GameDoc; afterMint?: SeatDoc } = {}): { store: RejoinStore; calls: Calls } {
  const calls: Calls = { minted: [], failed: [], stamped: [] };
  let current = over.row === undefined ? { playerId: PID, seat: seat() } : over.row;
  let minted = false;
  const s: RejoinStore = {
    findByHash: async () => current,
    getGame: async () => over.game ?? game(),
    getSeat: async () => (minted && over.afterMint !== undefined ? over.afterMint : current?.seat),
    stampFirstSignIn: async (_g, _p, now) => {
      calls.stamped.push(now);
      if (current !== null) current.seat = { ...current.seat, firstSignInAt: now };
    },
  };
  return {
    store: s,
    calls,
  };
}

const mintOf = (calls: Calls) => async (uid: string, ep: number) => {
  calls.minted.push({ uid, ep });
  return `token-${ep}`;
};

const failOf = (calls: Calls) => async (kind: string) => {
  calls.failed.push(kind);
};

const run = async (over: Parameters<typeof store>[0] = {}, input: { gameId: string; secret: string } = { gameId: GAME, secret: SECRET }) => {
  const { store: s, calls } = store(over);
  // A store whose getSeat flips to `afterMint` only after the mint: the S3 hook.
  let mintedOnce = false;
  const mint = async (uid: string, ep: number) => {
    calls.minted.push({ uid, ep });
    mintedOnce = true;
    return `token-${ep}`;
  };
  const storeWithHook: RejoinStore = {
    ...s,
    getSeat: async (g, p) => (mintedOnce && over.afterMint !== undefined ? over.afterMint : s.getSeat(g, p)),
  };
  const body = await rejoinBody(storeWithHook, input, { now: 500, mint: over === undefined ? mintOf(calls) : mint, fail: failOf(calls) });
  return { body, calls };
};

describe("V1 the uniform NOT_FOUND body", () => {
  const cases: [string, Parameters<typeof store>[0]][] = [
    ["an unknown game (no seat match)", { row: null }],
    ["a rotated hash", { row: { playerId: PID, seat: seat() }, afterMint: seat({ secretHash: "x".repeat(43) }) }],
    ["a revoked seat", { row: { playerId: PID, seat: seat({ revokedAt: 9 }) } }],
    ["a departed player (left)", { row: { playerId: PID, seat: seat() }, game: game({ players: [{ id: PID, uid: UID, status: "left" }] as never }) }],
    ["a removed player", { row: { playerId: PID, seat: seat() }, game: game({ players: [{ id: PID, uid: UID, status: "removed" }] as never }) }],
    ["a player record that is gone", { row: { playerId: PID, seat: seat() }, game: game({ players: [] }) }],
    ["a deleting game", { game: game({ store: { schema: 1, viewsRev: 1, updatedAt: 1, deleting: { at: 1, by: "host" } } as unknown as GameDoc["store"] }) }],
    ["a seat whose uid the player record does not own", { game: game({ players: [{ id: PID, uid: "seat:other", status: "writing" } as never] }) }],
  ];

  test("every failure answers exactly {ok:false, reason:NOT_FOUND, version:0}", async () => {
    for (const [label, over] of cases) {
      const { body } = await run(over);
      expect({ label, body }).toEqual({ label, body: { ok: false, reason: "NOT_FOUND", version: 0 } });
    }
  });

  test("malformed gameId/secret values (any type) are the same NOT_FOUND, never invalid-argument", async () => {
    for (const input of [
      { gameId: "", secret: SECRET },
      { gameId: GAME, secret: "" },
      { gameId: "short", secret: SECRET },
      { gameId: GAME, secret: "nope" },
      { gameId: GAME, secret: "x".repeat(64) },
    ]) {
      const { body } = await run({ row: null }, input);
      expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
    }
  });
});

describe("V2 the failure counter", () => {
  test("is written before the response resolves, even for a malformed body", async () => {
    let written = false;
    const { store: s } = store({ row: null });
    const body = await rejoinBody(s, { gameId: "short", secret: "" }, {
      now: 1,
      mint: async () => "t",
      fail: async () => {
        await Bun.sleep(5);
        written = true;
      },
    });
    expect(written).toBe(true);
    expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
  });

  test("a hit writes no failure and the buckets are keyed by the claimed gameId and the IP hash only", () => {
    const specs = rejoinLimits({ db: {} as never, uid: null, provider: "custom", ipHash: "ip-hash", input: { v: 1, gameId: GAME, secret: SECRET } }) as readonly LimitSpec[];
    expect(specs).toEqual([
      { kind: "rejoin_fail_ip", raw: "ip-hash", limit: BUCKETS.rejoin_fail_ip.limit.value(), windowMs: BUCKETS.rejoin_fail_ip.windowMs, lockMs: BUCKETS.rejoin_fail_ip.lockMs, mode: "failure" },
      { kind: "rejoin_fail_game", raw: GAME, limit: BUCKETS.rejoin_fail_game.limit.value(), windowMs: BUCKETS.rejoin_fail_game.windowMs, lockMs: BUCKETS.rejoin_fail_game.lockMs, mode: "failure" },
    ]);
    expect(JSON.stringify(specs)).not.toContain(SECRET);
    // A long claimed id is sliced, as the handler does, so the counter cannot hold an unbounded string.
    const long = rejoinLimits({ db: {} as never, uid: null, provider: "custom", ipHash: null, input: { v: 1, gameId: "g".repeat(80), secret: SECRET } }) as readonly LimitSpec[];
    expect(long[1]?.raw).toBe("g".repeat(64));
    // A non-string `gameId` parses to `""` (the wire schema's `.catch`), so every malformed request counts the same `""`
    // bucket. Pinned here so the documented behaviour cannot drift (LLD 4 9, LLD 5 7.3).
    const parsed = RejoinRequestSchema.parse({ v: 1, gameId: 123, secret: SECRET });
    expect(parsed.gameId).toBe("");
    const malformed = rejoinLimits({ db: {} as never, uid: null, provider: "custom", ipHash: "ip-hash", input: parsed }) as readonly LimitSpec[];
    expect(malformed[1]?.raw).toBe("");
  });
});

describe("V3 the mint and the post-mint re-read", () => {
  test("mint carries ep = seat.epoch and the uid", async () => {
    const { calls, body } = await run({ row: { playerId: PID, seat: seat({ epoch: 4 }) } });
    expect(calls.minted).toEqual([{ uid: UID, ep: 4 }]);
    expect(body).toEqual({ ok: true, playerId: PID, customToken: "token-4" });
  });

  test("a hash, epoch or revocation change after the mint discards the token as NOT_FOUND", async () => {
    for (const changed of [seat({ secretHash: "y".repeat(43) }), seat({ epoch: 1 }), seat({ revokedAt: 2 }), seat({ secretHash: null })]) {
      const { body, calls } = await run({ row: { playerId: PID, seat: seat() }, afterMint: changed });
      expect(calls.minted).toHaveLength(1);
      expect(body).toEqual({ ok: false, reason: "NOT_FOUND", version: 0 });
    }
  });

  test("firstSignInAt is stamped only when it is literally null", async () => {
    const fresh = await run({ row: { playerId: PID, seat: seat({ firstSignInAt: null }) } });
    expect(fresh.calls.stamped).toEqual([500]);
    expect(fresh.body).toMatchObject({ ok: true });
    const already = await run({ row: { playerId: PID, seat: seat({ firstSignInAt: 3 }) } });
    expect(already.calls.stamped).toEqual([]);
  });

  test("a success writes no game, view or version: the body has no version and rejoin only stamps the seat", async () => {
    const { body } = await run();
    expect(body).toEqual({ ok: true, playerId: PID, customToken: "token-0" });
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });
});
