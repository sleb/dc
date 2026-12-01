import { describe, expect, test } from "bun:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { hostGameRowOf, hostListQuery, hostPageOf } from "./list";
import { registryQuery } from "./registry-query";

// H5 (LLD 5 sections 3.1 and 3.3, LLD 3 ST8/ST9): the pure half of `listGamesByHost`. A row derives `roomCode` from
// the aggregate (only LOBBY/WRITING/PLAYING hold a code), `playerCount` from the roster, and a `store.deleting` game is
// filtered out — but `next` comes from the last *raw* document read, so a filtered row cannot make a page loop. The
// emulator query itself is H11 (`functions/test-integration/host/list.test.ts`).

type Doc = { id: string; data(): Record<string, unknown>; get(field: string): unknown };
const doc = (id: string, data: Record<string, unknown>): Doc => ({ id, data: () => data, get: (f) => data[f] });
const game = (over: Record<string, unknown> = {}) => ({
  phase: "LOBBY",
  roomCode: "BCDF",
  createdAt: 100,
  players: [{ id: "p_a", status: "writing" }, { id: "p_b", status: "active" }],
  store: { deleting: null },
  ...over,
});
const G1 = "a".repeat(20);
const G2 = "b".repeat(20);

// Query equality (the waiting.test.ts pattern): `hostListQuery` is exactly the registry's `gamesByHost` entry plus the
// limit and the two-value cursor. The explicit `__name__` DESC is the direction Firestore already implies after
// createdAt DESC (and the committed index serves it); ASC would need an uncommitted index.
const app = getApps().find((a) => a.name === "list-test") ?? initializeApp({ projectId: "demo-deepcuts" }, "list-test");
const fs = getFirestore(app);
const expected = (hostId: string, limit: number) => registryQuery(fs, "gamesByHost", { values: { hostId } }).orderBy(FieldPath.documentId(), "desc").limit(limit);

describe("H5 hostGameRowOf", () => {
  test("H5 roomCode is present only in LOBBY, WRITING and PLAYING", () => {
    for (const phase of ["LOBBY", "WRITING", "PLAYING"]) expect(hostGameRowOf(G1, game({ phase }))?.roomCode).toBe("BCDF");
    for (const phase of ["FINISHED", "ENDED"]) expect(hostGameRowOf(G1, game({ phase }))?.roomCode).toBeNull();
  });

  test("H5 a deleting game is filtered out even in LOBBY", () => {
    expect(hostGameRowOf(G1, game({ store: { deleting: { at: 1, by: "host" } } }))).toBeNull();
  });

  test("H5 playerCount is the seated count and createdAt is the aggregate's", () => {
    expect(hostGameRowOf(G1, game({ players: [{ status: "writing" }, { status: "ready" }, { status: "active" }], createdAt: 42 }))).toEqual({ gameId: G1, roomCode: "BCDF", phase: "LOBBY", playerCount: 3, createdAt: 42 });
  });

  test("H5 departed and removed records are not counted", () => {
    const players = [{ status: "writing" }, { status: "left" }, { status: "removed" }, { status: "active" }];
    expect(hostGameRowOf(G1, game({ players }))?.playerCount).toBe(2);
  });
});

describe("H5 hostPageOf", () => {
  test("H5 newest-first rows and a short page has next null", () => {
    const page = hostPageOf([doc(G1, game({ createdAt: 200 }))], 2);
    expect(page.games.map((g) => g.gameId)).toEqual([G1]);
    expect(page.next).toBeNull();
  });

  test("H5 a full raw page yields next from the last raw document, even when that row is filtered", () => {
    const raw = [doc(G1, game({ createdAt: 200 })), doc(G2, game({ createdAt: 100, store: { deleting: { at: 1, by: "host" } } }))];
    const page = hostPageOf(raw, 2);
    expect(page.games.map((g) => g.gameId)).toEqual([G1]);
    // The cursor is the filtered document: the next page starts after it, so no row is skipped or repeated.
    expect(page.next).toEqual({ createdAt: 100, gameId: G2 });
  });

  test("H5 the cursor round-trips as {createdAt, gameId}", () => {
    const page = hostPageOf([doc(G1, game({ createdAt: 200 })), doc(G2, game({ createdAt: 100 }))], 2);
    expect(page.next).toEqual({ createdAt: 100, gameId: G2 });
    expect(JSON.parse(JSON.stringify(page.next))).toEqual({ createdAt: 100, gameId: G2 });
  });
});

describe("H5 hostListQuery", () => {
  test("H5 is the registry gamesByHost query plus limit and startAfter(createdAt, gameId)", () => {
    const hostId = "host-1";
    expect(hostListQuery(fs, { hostId, limit: 10 }).isEqual(expected(hostId, 10))).toBe(true);
    expect(hostListQuery(fs, { hostId, limit: 10 }).isEqual(expected(hostId, 9))).toBe(false);
    expect(hostListQuery(fs, { hostId }).isEqual(expected(hostId, 50))).toBe(true);
    const after = { createdAt: 2000, gameId: G1 };
    expect(hostListQuery(fs, { hostId, limit: 10, after }).isEqual(expected(hostId, 10).startAfter(after.createdAt, after.gameId))).toBe(true);
    expect(hostListQuery(fs, { hostId, limit: 10, after }).isEqual(expected(hostId, 10).startAfter(2000, G2))).toBe(false);
  });
});
