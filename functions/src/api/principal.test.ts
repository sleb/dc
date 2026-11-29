import { describe, expect, test } from "bun:test";
import type { CallableRequest } from "firebase-functions/v2/https";
import { principalOf } from "./principal";
import { RejectionError } from "./reject";

// H7 (LLD 4 section 2.2 ID1, LLD 5 section 4.2): the ID1 table pins the principal classification as built. The host
// branch is the whole host identity seam of 4.4; the seat half is 4.5's. `principalOf` is pure, so this is a table.

const seat = (over: Record<string, unknown> = {}, uid = `seat:${"g".repeat(20)}:p_abcdef27`) => ({ uid, token: { firebase: { sign_in_provider: "custom" }, auth_time: 100, ep: 0, ...over } });
const auth = (o: Record<string, unknown>) => o as unknown as CallableRequest["auth"];
const reasonOf = (a: CallableRequest["auth"]): string | null => {
  try {
    principalOf(a);
    return null;
  } catch (e) {
    return e instanceof RejectionError ? e.reason : "not-a-rejection";
  }
};

describe("H7 principalOf ID1", () => {
  test("H7 no auth is guest", () => {
    expect(principalOf(undefined)).toEqual({ kind: "guest" });
  });

  test("H7 a verified email is a host, whatever the provider name says", () => {
    expect(principalOf(auth({ uid: "host-1", token: { firebase: { sign_in_provider: "password" }, email: "host@example.test", email_verified: true } }))).toEqual({ kind: "host", uid: "host-1" });
    // The host branch does not require a particular non-custom provider; the project enables email link only.
    expect(principalOf(auth({ uid: "host-2", token: { firebase: { sign_in_provider: "emailLink" }, email: "h@example.test", email_verified: true } }))).toEqual({ kind: "host", uid: "host-2" });
  });

  test("H7 an unverified or absent email is refused", () => {
    expect(reasonOf(auth({ uid: "u", token: { firebase: { sign_in_provider: "password" }, email: "h@example.test", email_verified: false } }))).toBe("NOT_AUTHORIZED");
    expect(reasonOf(auth({ uid: "u", token: { firebase: { sign_in_provider: "password" }, email: "h@example.test" } }))).toBe("NOT_AUTHORIZED");
    expect(reasonOf(auth({ uid: "u", token: { firebase: { sign_in_provider: "password" } } }))).toBe("NOT_AUTHORIZED");
  });

  test("H7 anonymous is a spectator even if the token carries an email claim", () => {
    expect(principalOf(auth({ uid: "anon-1", token: { firebase: { sign_in_provider: "anonymous" }, email: "x@example.test", email_verified: true } }))).toEqual({ kind: "spectator", uid: "anon-1" });
  });

  test("H7 a custom seat uid with a non-negative integer ep is a seat", () => {
    const p = principalOf(auth(seat()));
    expect(p).toMatchObject({ kind: "seat", uid: `seat:${"g".repeat(20)}:p_abcdef27`, gameId: "g".repeat(20), playerId: "p_abcdef27", ep: 0, authTime: 100 });
  });

  test("H7 a custom token we would never mint is refused", () => {
    expect(reasonOf(auth(seat({}, "not-a-seat")))).toBe("NOT_AUTHORIZED");
    expect(reasonOf(auth(seat({}, `seat:${"g".repeat(20)}:p_ABCDEF27`)))).toBe("NOT_AUTHORIZED");
    for (const ep of [undefined, null, 1.5, -1, "0"]) expect(reasonOf(auth(seat({ ep })))).toBe("NOT_AUTHORIZED");
  });
});
