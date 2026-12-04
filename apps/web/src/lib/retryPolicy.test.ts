import { describe, expect, test } from "bun:test";
import { CallError } from "../firebase/callable";
import { backoffMs, codeOf, isClientOutdated, TRANSIENT } from "./retryPolicy";

describe("retryPolicy", () => {
  test("TRANSIENT is one set for callables and the Auth network", () => {
    expect([...TRANSIENT].sort()).toEqual([
      "auth/network-request-failed",
      "functions/aborted",
      "functions/deadline-exceeded",
      "functions/unavailable",
    ]);
  });

  test("isClientOutdated is exactly failed-precondition with the CLIENT_OUTDATED reason", () => {
    expect(isClientOutdated(new CallError("functions/failed-precondition", { reason: "CLIENT_OUTDATED" }))).toBe(true);
    expect(isClientOutdated(new CallError("functions/failed-precondition", { reason: "OTHER" }))).toBe(false);
    expect(isClientOutdated(new CallError("functions/unavailable", { reason: "CLIENT_OUTDATED" }))).toBe(false);
    expect(isClientOutdated({ code: "functions/failed-precondition", details: { reason: "CLIENT_OUTDATED" } })).toBe(false);
    expect(isClientOutdated(null)).toBe(false);
  });

  test("codeOf reads a string code and is empty for anything else", () => {
    expect(codeOf({ code: "functions/aborted" })).toBe("functions/aborted");
    expect(codeOf({ code: 10 })).toBe("10");
    expect(codeOf(null)).toBe("");
    expect(codeOf("x")).toBe("");
  });

  test("backoffMs doubles from one second and caps at thirty", () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});
