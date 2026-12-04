import { describe, expect, test } from "bun:test";
import { GAME_ID, HOST_UID, pid, seatUidOf } from "./factories";
import { cmd, host, seat } from "./run";

describe("engine test run helpers", () => {
  test("cmd is the identity cast the registry needs", () => {
    const c: object = { type: "leave" };
    expect(Object.is(cmd(c), c)).toBe(true);
  });

  test("host is the host actor", () => {
    expect(host).toEqual({ kind: "user", uid: HOST_UID });
  });

  test("seat(0) is the host; seat(n) is player n's seat", () => {
    expect(seat(0)).toEqual(host);
    expect(seat(3)).toEqual({ kind: "user", uid: seatUidOf(GAME_ID, pid(3)) });
  });
});
