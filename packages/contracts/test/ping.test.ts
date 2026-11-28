import { expect, test } from "bun:test";
import { CONTRACT_V, PingRequestSchema, PingResponseSchema } from "../src/index";

// P1 (#38): the `ping` pair. Every successful response is strict-parsed by the wrapper (API8), so the response schema is
// strict; the request strips what it does not name (API9, the skew tolerance of the emulator `gate` probe).

test("P1 the request parses `{v}` and strips an unknown field", () => {
  expect(PingRequestSchema.parse({ v: 1 })).toEqual({ v: 1 });
  expect(PingRequestSchema.parse({ v: 1, extra: "x" })).toEqual({ v: 1 });
});

test("P1 the request rejects a missing or non-integer `v`", () => {
  expect(PingRequestSchema.safeParse({}).success).toBe(false);
  expect(PingRequestSchema.safeParse({ v: 1.5 }).success).toBe(false);
  expect(PingRequestSchema.safeParse({ v: "1" }).success).toBe(false);
});

test("P1 the response is `{ok:true, node, sv}` and never an extra field", () => {
  const ok = { ok: true as const, node: "v22.0.0", sv: CONTRACT_V };
  expect(PingResponseSchema.parse(ok)).toEqual(ok);
  expect(PingResponseSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  expect(PingResponseSchema.safeParse({ ok: true, node: "v22.0.0" }).success).toBe(false);
});
