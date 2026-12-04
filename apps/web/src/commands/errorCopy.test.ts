import { describe, expect, test } from "bun:test";
import { DETAIL_BY_CODE, ERROR_CODES } from "@dc/contracts";
import { en } from "../i18n/en";
import { errorCopy } from "./errorCopy";

const text = (...args: Parameters<typeof errorCopy>): string | undefined => en[errorCopy(...args)];

describe("commands/errorCopy (LLD 7 section 9.4, WC13)", () => {
  test("T12 every code and every detail has its own copy", () => {
    for (const code of ERROR_CODES) {
      expect([code, text(code)]).not.toEqual([code, en["error.generic"]]);
      expect(text(code)).toBeTruthy();
      for (const detail of (DETAIL_BY_CODE as Partial<Record<string, readonly string[]>>)[code] ?? []) {
        expect(text(code, detail)).toBeTruthy();
        expect([detail, text(code, detail)]).not.toEqual([detail, en["error.generic"]]);
      }
    }
  });

  test("T12 the table of section 9.4, with the join and removeCard contexts", () => {
    expect(text("STALE")).toBe("The round changed while you were choosing. Take another look.");
    expect(text("NOT_AUTHORIZED", "seat_revoked")).toBe("Your link was replaced. Ask the host for the new one.");
    expect(text("NOT_FOUND")).toBe("That card is no longer in the game.");
    expect(text("NOT_FOUND", undefined, "removePlayer")).toBe("That player is no longer in the game.");
    expect(text("NOT_FOUND", "seat_replaced", "removePlayer")).toBe(text("NOT_FOUND", "seat_replaced"));
    expect(text("NOT_FOUND", undefined, "join")).toContain("We couldn't find that game.");
    expect(text("NOT_FOUND", "seat_replaced")).toContain("Ask the host for the latest one.");
    for (const detail of ["minimums", "below_minimum"]) {
      expect(text("NOT_PLAYABLE", detail)).toBe("The game doesn't have enough cards for that.");
      expect(text("NOT_PLAYABLE", detail, "removeCard")).toContain("You can end the game instead.");
    }
    expect(text("NOT_PLAYABLE", "players", "removeCard")).toBe(text("NOT_PLAYABLE", "players"));
    expect(text("RATE_LIMITED")).toContain("{seconds}");
  });

  test("T12 an unknown reason is generic and an unknown detail falls back to its code", () => {
    for (const reason of ["SOMETHING_NEW", "toString", "__proto__"]) expect(errorCopy(reason, "x")).toBe("error.generic");
    for (const detail of ["something_new", "toString"]) {
      expect(errorCopy("NOT_AUTHORIZED", detail)).toBe(errorCopy("NOT_AUTHORIZED"));
      expect(errorCopy("STALE", detail)).toBe(errorCopy("STALE"));
    }
  });
});
