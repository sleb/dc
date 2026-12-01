import { describe, expect, test } from "bun:test";
import type { Firestore } from "firebase-admin/firestore";
import type { OutboxRow } from "../store/types";
import { firestoreRevokeStore, firestoreRowStore, handleIdentityRow, revokeSeat } from "./revoke";
import type { RevokeAuth, RevokeStore, RowStore } from "./revoke";

// V6-V7 (LLD 4 sections 6.2 and 12.1; ID8, ID18): the seat update first, then the Auth disable (or a disabled
// tombstone), then refresh-token revocation; the order is individually safe and the whole is idempotent. The identity row
// handler touches `notify` rows never, writes `processedAt` once, and both PlayerLeft and PlayerRemoved revoke.

const GAME = "g".repeat(20);
const PID = "p_abcdef27";
const UID = `seat:${GAME}:${PID}`;

interface Log { calls: string[] }

const fakeStore = (over: { seat?: Record<string, unknown> | undefined } = {}): { store: RevokeStore; log: Log; updates: Record<string, unknown>[] } => {
  const log: Log = { calls: [] };
  const updates: Record<string, unknown>[] = [];
  const seat = "seat" in over ? over.seat : { uid: UID, revokedAt: null };
  return {
    log,
    updates,
    store: {
      getSeat: async () => {
        log.calls.push("getSeat");
        return seat as never;
      },
      updateSeat: async (_g, _p, patch) => {
        log.calls.push("updateSeat");
        updates.push(patch);
      },
    },
  };
};

const fakeAuth = (over: { missing?: boolean } = {}): { auth: RevokeAuth; log: Log } => {
  const log: Log = { calls: [] };
  return {
    log,
    auth: {
      updateUser: async () => {
        log.calls.push("updateUser");
        if (over.missing) throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      },
      createUser: async () => {
        log.calls.push("createUser");
      },
      revokeRefreshTokens: async () => {
        log.calls.push("revokeRefreshTokens");
      },
    },
  };
};

describe("V6 revokeSeat", () => {
  test("updates the seat first, then disables the user, then revokes refresh tokens", async () => {
    const { store, log } = fakeStore();
    const { auth, log: alog } = fakeAuth();
    await revokeSeat(store, auth, GAME, PID, 1_234);
    expect(log.calls).toEqual(["getSeat", "updateSeat"]);
    expect(alog.calls).toEqual(["updateUser", "revokeRefreshTokens"]);
  });

  test("writes revokedAt once (the existing value wins), nulls the hash and ceils notBefore", async () => {
    const { store, updates } = fakeStore({ seat: { uid: UID, revokedAt: 99 } });
    await revokeSeat(store, fakeAuth().auth, GAME, PID, 5_000_123);
    expect(updates).toEqual([{ revokedAt: 99, secretHash: null, notBefore: 5_001 }]);
    const fresh = fakeStore();
    await revokeSeat(fresh.store, fakeAuth().auth, GAME, PID, 5_000_123);
    expect(fresh.updates[0]?.revokedAt).toBe(5_000_123);
  });

  test("a missing seat is a no-op (the host's own seat has no seats doc)", async () => {
    const { store, log, updates } = fakeStore({ seat: undefined });
    const { auth, log: alog } = fakeAuth();
    await revokeSeat(store, auth, GAME, PID, 1);
    expect(log.calls).toEqual(["getSeat"]);
    expect(alog.calls).toEqual([]);
    expect(updates).toEqual([]);
  });

  test("a never-signed-in user gets a disabled tombstone", async () => {
    const { store } = fakeStore();
    const { auth, log } = fakeAuth({ missing: true });
    await revokeSeat(store, auth, GAME, PID, 1);
    expect(log.calls).toEqual(["updateUser", "createUser", "revokeRefreshTokens"]);
  });

  test("a seat uid that is not this game's seat is an invariant failure, and nothing is written", async () => {
    const { store, log } = fakeStore({ seat: { uid: "seat:othergame:p_abcdef27", revokedAt: null } });
    const { auth, log: alog } = fakeAuth();
    await expect(revokeSeat(store, auth, GAME, PID, 1)).rejects.toThrow(/invariant/i);
    expect(log.calls).toEqual(["getSeat"]);
    expect(alog.calls).toEqual([]);
  });
});

// The real stores, not the fakes: a cascade that deletes the row or the seat between this handler's read and its write
// must be a completed no-op, not a retryable failure (ID18).
const firestoreStub = (update: () => Promise<void>): Firestore => ({ doc: () => ({ update }) }) as unknown as Firestore;
const firestoreNotFound = () => Object.assign(new Error("5 NOT_FOUND: no entity to update"), { code: 5 });
const firestoreInternal = () => Object.assign(new Error("13 INTERNAL: backend down"), { code: 13 });

describe("V6b a row or seat the cascade already deleted is a no-op", () => {
  test("updateSeat tolerates Firestore not-found and still fails on any other error", async () => {
    const gone = firestoreRevokeStore(firestoreStub(async () => Promise.reject(firestoreNotFound())));
    await expect(gone.updateSeat(GAME, PID, { revokedAt: 1, secretHash: null, notBefore: 1 })).resolves.toBeUndefined();
    const broken = firestoreRevokeStore(firestoreStub(async () => Promise.reject(firestoreInternal())));
    await expect(broken.updateSeat(GAME, PID, { revokedAt: 1, secretHash: null, notBefore: 1 })).rejects.toThrow(/INTERNAL/);
  });

  test("setProcessedAt tolerates Firestore not-found and still fails on any other error", async () => {
    const gone = firestoreRowStore(firestoreStub(async () => Promise.reject(firestoreNotFound())));
    await expect(gone.setProcessedAt(GAME, "v2_0", 7)).resolves.toBeUndefined();
    const broken = firestoreRowStore(firestoreStub(async () => Promise.reject(firestoreInternal())));
    await expect(broken.setProcessedAt(GAME, "v2_0", 7)).rejects.toThrow(/INTERNAL/);
  });
});

const row = (over: Partial<OutboxRow> = {}): OutboxRow => ({
  id: "v2_0",
  gameId: GAME,
  version: 2,
  i: 0,
  topic: "identity",
  event: { t: "PlayerLeft", playerId: PID } as never,
  at: 1,
  roster: [],
  judgeId: null,
  paused: false,
  waitingOn: [],
  processedAt: null,
  expiresAt: {} as never,
  ...over,
});

function rowStore(over: { row?: OutboxRow } = {}): { store: RowStore; writes: number[]; calls: string[] } {
  const writes: number[] = [];
  const calls: string[] = [];
  let current = "row" in over ? over.row : row();
  return {
    writes,
    calls,
    store: {
      getRow: async () => {
        calls.push("getRow");
        return current;
      },
      setProcessedAt: async (_g, _r, now) => {
        calls.push("setProcessedAt");
        writes.push(now);
        current = current === undefined ? current : { ...current, processedAt: now };
      },
    },
  };
}

describe("V7 handleIdentityRow", () => {
  test("a notify row is untouched and writes nothing", async () => {
    const { store, writes } = rowStore({ row: row({ topic: "notify" }) });
    const revoked: string[] = [];
    await handleIdentityRow(store, { revoke: async (g, p) => void revoked.push(`${g}:${p}`) }, GAME, "v2_0", 7);
    expect(revoked).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("an already-processed row is a no-op", async () => {
    const { store, writes } = rowStore({ row: row({ processedAt: 3 }) });
    const revoked: string[] = [];
    await handleIdentityRow(store, { revoke: async (g, p) => void revoked.push(`${g}:${p}`) }, GAME, "v2_0", 7);
    expect(revoked).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("PlayerLeft and PlayerRemoved both revoke, then processedAt is written once", async () => {
    for (const t of ["PlayerLeft", "PlayerRemoved"] as const) {
      const { store, writes } = rowStore({ row: row({ event: { t, playerId: PID } as never }) });
      const revoked: string[] = [];
      await handleIdentityRow(store, { revoke: async (g, p) => void revoked.push(`${g}:${p}`) }, GAME, "v2_0", 7);
      expect(revoked).toEqual([`${GAME}:${PID}`]);
      expect(writes).toEqual([7]);
      // A second call finds processedAt set: one revocation effect in total.
      await handleIdentityRow(store, { revoke: async (g, p) => void revoked.push(`${g}:${p}`) }, GAME, "v2_0", 8);
      expect(revoked).toHaveLength(1);
      expect(writes).toEqual([7]);
    }
  });

  test("a missing row is a no-op", async () => {
    const { store, writes } = rowStore({ row: undefined as never });
    const revoked: string[] = [];
    await handleIdentityRow(store, { revoke: async (g, p) => void revoked.push(`${g}:${p}`) }, GAME, "missing", 7);
    expect(revoked).toEqual([]);
    expect(writes).toEqual([]);
  });
});
