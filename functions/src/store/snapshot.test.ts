import { describe, expect, test } from "bun:test";
import type { DocumentSnapshot } from "firebase-admin/firestore";
import { asData, dataOf } from "./snapshot";

const snap = (exists: boolean, data?: Record<string, unknown>): DocumentSnapshot =>
  ({ exists, data: () => (exists ? data : undefined) }) as unknown as DocumentSnapshot;

describe("snapshot helpers", () => {
  test("dataOf returns null for a missing document and the data for a present one", () => {
    expect(dataOf(snap(false))).toBeNull();
    expect(dataOf(snap(true, { a: 1 }))).toEqual({ a: 1 });
  });

  test("dataOf keeps the caller's type", () => {
    const e = dataOf<{ version: number }>(snap(true, { version: 3 }));
    expect(e?.version).toBe(3);
  });

  test("asData is the identity cast for writing an object as a document body", () => {
    const body = { a: 1 };
    expect(asData(body)).toBe(body);
  });
});
