import { describe, expect, test } from "bun:test";
import { gamePath, roundPath, viewPath } from "./paths";

describe("game document paths", () => {
  test("the aggregate, a view doc and a round doc share one prefix", () => {
    expect(gamePath("g1")).toBe("games/g1");
    expect(viewPath("g1", "spectator")).toBe("games/g1/views/spectator");
    expect(roundPath("g1", 3)).toBe("games/g1/rounds/3");
  });
});
