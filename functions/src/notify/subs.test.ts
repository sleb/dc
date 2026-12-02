import { describe, expect, test } from "bun:test";
import { clearSeatPushWith } from "../notify/subs";

// V9 (LLD 6 sections 2.3 and 2.4, LLD 4 section 6.1; ID18): `clearSeatPush` deletes the one `pushSubs/{uid}_{gameId}`
// row after a reissue commits; a second call is silent (the SDK delete of a missing document succeeds).

describe("V9 clearSeatPush", () => {
  test("deletes exactly pushSubs/{uid}_{gameId}", async () => {
    const deleted: string[] = [];
    const game = "gameaaaaaaaaaaaaaaaa";
    await clearSeatPushWith({ delete: async (path) => void deleted.push(path) })(game, "seat:gameaaaaaaaaaaaaaaaa:p_abcdef27");
    expect(deleted).toEqual(["pushSubs/seat:gameaaaaaaaaaaaaaaaa:p_abcdef27_gameaaaaaaaaaaaaaaaa"]);
  });

  test("a second call deletes the same path again without throwing", async () => {
    const deleted: string[] = [];
    const clear = clearSeatPushWith({ delete: async (path) => void deleted.push(path) });
    await expect(clear("gameaaaaaaaaaaaaaaaa", "seat:gameaaaaaaaaaaaaaaaa:p_abcdef27")).resolves.toBeUndefined();
    await expect(clear("gameaaaaaaaaaaaaaaaa", "seat:gameaaaaaaaaaaaaaaaa:p_abcdef27")).resolves.toBeUndefined();
    expect(deleted).toEqual([
      "pushSubs/seat:gameaaaaaaaaaaaaaaaa:p_abcdef27_gameaaaaaaaaaaaaaaaa",
      "pushSubs/seat:gameaaaaaaaaaaaaaaaa:p_abcdef27_gameaaaaaaaaaaaaaaaa",
    ]);
  });
});
