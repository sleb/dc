import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { NonNegInt, V } from "../src/wire";

describe("wire helpers", () => {
  test("NonNegInt is an integer at or above zero", () => {
    expect(NonNegInt.safeParse(0).success).toBe(true);
    expect(NonNegInt.safeParse(12).success).toBe(true);
    expect(NonNegInt.safeParse(-1).success).toBe(false);
    expect(NonNegInt.safeParse(1.5).success).toBe(false);
  });

  test("V is the request's v, an integer at or above one", () => {
    const schema = z.object(V);
    expect(schema.safeParse({ v: 1 }).success).toBe(true);
    expect(schema.safeParse({ v: 0 }).success).toBe(false);
    expect(schema.safeParse({ v: 1.5 }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(false);
  });
});
