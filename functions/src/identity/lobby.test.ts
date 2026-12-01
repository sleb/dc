import { describe, expect, test } from "bun:test";
import type { Firestore } from "firebase-admin/firestore";
import { lobbyBody, lobbyInfoBody } from "./join";

// J5/J6 (LLD 4 sections 8.1 and 8.2; ID10, ID14; Q5-Q7, Q9): the lobby body is pure, the kill switch is NOT_FOUND, and a
// malformed code is a miss. The emulator suite proves the wire and the refund.

const GAME = "g".repeat(20);
const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

const player = (n: number, status = "writing") => ({ id: `p_aaaaaa${String(n).padStart(2, "0").slice(0, 2)}`, uid: `seat:${GAME}:p_aaaaaa${n}`, status });
const game = (over: Record<string, unknown> = {}) => ({
  id: GAME,
  phase: "LOBBY",
  totalJoins: 1,
  players: [player(0)],
  store: { deleting: null },
  ...over,
});
const seated = (n: number) => Array.from({ length: n }, (_, i) => player(i));

const errOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

describe("J6 lobbyBody", () => {
  test("a lobby with one seated player is joinable with the seated count", () => {
    expect(lobbyBody(game())).toEqual({ ok: true, joinable: true, playerCount: 1 });
    expect(lobbyBody(game({ phase: "WRITING" }))).toEqual({ ok: true, joinable: true, playerCount: 1 });
    expect(lobbyBody(game({ phase: "PLAYING" }))).toEqual({ ok: true, joinable: true, playerCount: 1 });
  });

  test("a missing game, FINISHED/ENDED, deleting, ten seated or the total-join cap is the uniform false", () => {
    for (const g of [
      undefined,
      game({ phase: "FINISHED" }),
      game({ phase: "ENDED" }),
      game({ store: { deleting: { at: 1, by: "host" } } }),
      game({ players: seated(10), totalJoins: 10 }),
      game({ totalJoins: 50 }),
    ]) {
      expect(lobbyBody(g)).toEqual({ ok: true, joinable: false });
    }
  });

  test("left and removed records are not seated and do not count", () => {
    expect(lobbyBody(game({ players: [player(0), player(1, "left"), player(2, "removed")] }))).toEqual({ ok: true, joinable: true, playerCount: 1 });
  });

  test("the body never carries a game id", () => {
    expect(Object.keys(lobbyBody(game()))).toEqual(["ok", "joinable", "playerCount"]);
    expect(Object.keys(lobbyBody(undefined))).toEqual(["ok", "joinable"]);
  });
});

describe("J5/J9 lobbyInfoBody", () => {
  const fakeDb = (docs: Record<string, unknown>, reads: string[] = []) =>
    ({
      doc(path: string) {
        return {
          get: async () => {
            reads.push(path);
            return { exists: path in docs, data: () => docs[path] };
          },
        };
      },
    }) as unknown as Firestore;

  const opts = (over: Record<string, unknown> = {}) => ({ now: NOW, windowMs: 72 * HOUR, enabled: true, refundCodeIp: async () => undefined, refundCodeCode: async () => undefined, ...over });

  test("the kill switch is NOT_FOUND, reads nothing and refunds both code buckets", async () => {
    const reads: string[] = [];
    const refunds: string[] = [];
    const e = await errOf(
      lobbyInfoBody(
        fakeDb({}, reads),
        { code: "BCDF" },
        opts({ enabled: false, refundCodeIp: async () => void refunds.push("code_ip"), refundCodeCode: async () => void refunds.push("code_code") }),
      ),
    );
    expect(e).toMatchObject({ name: "RejectionError", reason: "NOT_FOUND", version: 0 });
    expect(reads).toEqual([]);
    expect(refunds).toEqual(["code_ip", "code_code"]);
  });

  test("a malformed code is a miss, with no refund", async () => {
    const reads: string[] = [];
    const refunds: string[] = [];
    const body = await lobbyInfoBody(fakeDb({}, reads), { code: "abc" }, opts({ refundCodeIp: async () => void refunds.push("code_ip"), refundCodeCode: async () => void refunds.push("code_code") }));
    expect(body).toEqual({ ok: true, joinable: false });
    expect(reads).toEqual([]);
    expect(refunds).toEqual([]);
  });

  test("a live code hit refunds code_ip once and returns the game's body", async () => {
    const refunds: string[] = [];
    const docs = { "roomCodes/BCDF": { gameId: GAME, createdAt: NOW - HOUR }, [`games/${GAME}`]: game() };
    const body = await lobbyInfoBody(fakeDb(docs), { code: "BCDF" }, opts({ refundCodeIp: async () => void refunds.push("code_ip") }));
    expect(body).toEqual({ ok: true, joinable: true, playerCount: 1 });
    expect(refunds).toEqual(["code_ip"]);
  });

  test("an expired code is a miss, with no refund", async () => {
    const refunds: string[] = [];
    const docs = { "roomCodes/BCDF": { gameId: GAME, createdAt: NOW - 73 * HOUR }, [`games/${GAME}`]: game() };
    const body = await lobbyInfoBody(fakeDb(docs), { code: "BCDF" }, opts({ refundCodeIp: async () => void refunds.push("code_ip") }));
    expect(body).toEqual({ ok: true, joinable: false });
    expect(refunds).toEqual([]);
  });

  test("a gameId target reads the game directly and never refunds a code bucket", async () => {
    const refunds: string[] = [];
    const body = await lobbyInfoBody(fakeDb({ [`games/${GAME}`]: game() }), { gameId: GAME }, opts({ refundCodeIp: async () => void refunds.push("code_ip") }));
    expect(body).toEqual({ ok: true, joinable: true, playerCount: 1 });
    expect(refunds).toEqual([]);
  });
});
