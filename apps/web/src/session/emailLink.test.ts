import { expect, test } from "bun:test";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { en } from "../i18n/en";
import { LAZY_COPY } from "../i18n/lazyCopy";
import { authErrorKey, recordSend, sendWaitSec } from "./emailLink";

const NOW = 10_000_000_000;

// T5 (LLD 7 section 3.3): a courtesy limit, 60 s between sends and 5 an hour per browser; the server has its own.
test("T5 60 s between sends and five an hour", () => {
  const local = memoryStorage();
  expect(sendWaitSec(local, NOW)).toBe(0);
  recordSend(local, NOW);
  expect(sendWaitSec(local, NOW)).toBe(60);
  expect(sendWaitSec(local, NOW + 59_001)).toBe(1);
  expect(sendWaitSec(local, NOW + 60_000)).toBe(0);
  for (let i = 1; i < 5; i++) recordSend(local, NOW + i * 60_000);
  expect(sendWaitSec(local, NOW + 5 * 60_000)).toBe(3600 - 300);
  expect(sendWaitSec(local, NOW + 3_600_000)).toBe(0);
});

test("T5 an unreadable record does not lock anyone out", () => {
  const local = memoryStorage();
  for (const junk of ["{", "null", '{"a":1}', '["x"]']) {
    local.set("dc.hostSends", junk);
    expect(sendWaitSec(local, NOW)).toBe(0);
  }
});

test("T5 each sign-in error has its copy; anything else is generic", () => {
  const text = (code: unknown) => {
    const key = authErrorKey({ code });
    return key === "error.generic" ? en[key] : LAZY_COPY[key];
  };
  expect(text("auth/invalid-email")).toBe("That email address doesn't look right.");
  for (const code of ["auth/expired-action-code", "auth/invalid-action-code"]) expect(text(code)).toBe("This link has expired or was already used. Send a new one.");
  expect(text("auth/too-many-requests")).toContain("Too many");
  expect(text("auth/network-request-failed")).toContain("connection");
  expect(authErrorKey(new Error("x"))).toBe("error.generic");
  expect(authErrorKey(null)).toBe("error.generic");
});
