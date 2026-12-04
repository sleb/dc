import { describe, expect, test } from "bun:test";
import type { Principal } from "../api/principal";
import { RejectionError } from "../api/reject";
import { hostUid, revokeRefreshTokensIfPresent } from "./common";
import type { TokenRevoker } from "./common";

const HOST: Principal = { kind: "host", uid: "host-uid" };

const reasonOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e instanceof RejectionError ? e.reason : e;
  }
  return "no throw";
};

describe("hostUid", () => {
  test("returns the uid of a host principal", () => {
    expect(hostUid(HOST)).toBe("host-uid");
  });

  test("a non-host principal is a typed NOT_AUTHORIZED refusal", () => {
    expect(reasonOf(() => hostUid({ kind: "guest" }))).toBe("NOT_AUTHORIZED");
    expect(reasonOf(() => hostUid({ kind: "spectator", uid: "s" }))).toBe("NOT_AUTHORIZED");
  });
});

describe("revokeRefreshTokensIfPresent", () => {
  const auth = (throws?: unknown): TokenRevoker & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      async revokeRefreshTokens(uid: string) {
        calls.push(uid);
        if (throws !== undefined) throw throws;
      },
    };
  };

  test("revokes the uid's refresh tokens", async () => {
    const a = auth();
    await revokeRefreshTokensIfPresent("u1", a);
    expect(a.calls).toEqual(["u1"]);
  });

  test("a missing Auth user is already signed out: success", async () => {
    const a = auth(Object.assign(new Error("no user"), { code: "auth/user-not-found" }));
    await revokeRefreshTokensIfPresent("u1", a);
    expect(a.calls).toEqual(["u1"]);
  });

  test("any other failure propagates", async () => {
    const a = auth(Object.assign(new Error("boom"), { code: "auth/internal-error" }));
    await expect(revokeRefreshTokensIfPresent("u1", a)).rejects.toThrow("boom");
  });
});
