import { describe, expect, test } from "bun:test";
import { IdentityPurgeError, purgeSeatsWith } from "./accounts";

// V8 (LLD 4 section 6.3; ID9): `purgeSeats` deletes only `seat:{gameId}:*` uids, never the host or another game's seat;
// it dedupes, chunks at 1000, counts failures and throws so the cascade stage retries, and treats unknown uids as success.

const G1 = "g".repeat(20);
const G2 = "h".repeat(20);
const pid = (n: number) => `p_${"abcdefghij"[n % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 10) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 100) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 1000) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 10000) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 100000) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 1000000) % 10] ?? "a"}${"abcdefghij"[Math.floor(n / 10000000) % 10] ?? "a"}`;
const uid = (game: string, n: number) => `seat:${game}:${pid(n)}`;

describe("V8 purgeSeats", () => {
  test("filters to this game's seat uids, dedupes, and never the host or a foreign seat", async () => {
    const calls: string[][] = [];
    const purge = purgeSeatsWith(
      { deleteUsers: async (uids) => (calls.push(uids), { failureCount: 0, successCount: uids.length }) },
      () => undefined,
    );
    const out = await purge({ gameId: G1, uids: [uid(G1, 1), uid(G1, 1), "host-uid", uid(G2, 2), "seat:junk", uid(G1, 3)] });
    expect(calls).toEqual([[uid(G1, 1), uid(G1, 3)]]);
    expect(out).toEqual({ requested: 6, deleted: 2 });
  });

  test("chunks 2,500 uids into 1,000 / 1,000 / 500", async () => {
    const sizes: number[] = [];
    const purge = purgeSeatsWith(
      { deleteUsers: async (uids) => (sizes.push(uids.length), { failureCount: 0, successCount: uids.length }) },
      () => undefined,
    );
    const out = await purge({ gameId: G1, uids: Array.from({ length: 2_500 }, (_, i) => uid(G1, i)) });
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(out).toEqual({ requested: 2_500, deleted: 2_500 });
  });

  test("unknown uids are success, and a second run deletes nothing", async () => {
    const calls: string[][] = [];
    const purge = purgeSeatsWith(
      { deleteUsers: async (uids) => (calls.push(uids), { failureCount: 0, successCount: 0 }) },
      () => undefined,
    );
    await purge({ gameId: G1, uids: [uid(G1, 1)] });
    await purge({ gameId: G1, uids: [uid(G1, 1)] });
    expect(calls).toEqual([[uid(G1, 1)], [uid(G1, 1)]]);
  });

  test("a failure is logged and throws IdentityPurgeError after every chunk has run", async () => {
    const logs: unknown[] = [];
    const sizes: number[] = [];
    let n = 0;
    const purge = purgeSeatsWith(
      {
        deleteUsers: async (uids) => {
          sizes.push(uids.length);
          n += 1;
          return { failureCount: n === 1 ? 2 : 0, successCount: uids.length };
        },
      },
      (f) => logs.push(f),
    );
    const p = purge({ gameId: G1, uids: Array.from({ length: 1_500 }, (_, i) => uid(G1, i)) });
    await expect(p).rejects.toBeInstanceOf(IdentityPurgeError);
    expect(sizes).toEqual([1000, 500]);
    expect(logs).toEqual([{ event: "auth.purge.partial", gameId: G1, failed: 2 }]);
    // A rerun after the failure succeeds: the failed stage is re-invoked, not poisoned.
    await expect(purge({ gameId: G1, uids: [uid(G1, 1)] })).resolves.toEqual({ requested: 1, deleted: 1 });
  });

  test("a throwing log sink never changes the outcome: only failureCount decides", async () => {
    const sink = () => {
      throw new Error("sink down");
    };
    const failing = purgeSeatsWith({ deleteUsers: async (uids) => ({ failureCount: 2, successCount: uids.length }) }, sink);
    // Not the sink's Error: the failures after every chunk are what the stage retries on.
    await expect(failing({ gameId: G1, uids: [uid(G1, 1)] })).rejects.toBeInstanceOf(IdentityPurgeError);
    const clean = purgeSeatsWith({ deleteUsers: async (uids) => ({ failureCount: 0, successCount: uids.length }) }, sink);
    await expect(clean({ gameId: G1, uids: [uid(G1, 1)] })).resolves.toEqual({ requested: 1, deleted: 1 });
  });
});
