import { describe, expect, test } from "bun:test";
import { canonicalJson } from "../src/canonical-json";

describe("canonicalJson", () => {
  test("sorts object keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: 2 } })).toBe('{"a":{"c":2,"d":[3,1]},"b":1}');
  });

  test("drops undefined object properties but keeps null", () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
    expect(canonicalJson([undefined, 1])).toBe("[null,1]");
  });

  test("a non-finite number has no JSON form and is null", () => {
    expect(canonicalJson({ n: Number.POSITIVE_INFINITY })).toBe('{"n":null}');
    expect(canonicalJson(Number.NaN)).toBe("null");
  });

  test("strings and booleans are JSON literals; an unsupported value is null", () => {
    expect(canonicalJson("a\u0000b")).toBe('"a\\u0000b"');
    expect(canonicalJson(true)).toBe("true");
    expect(canonicalJson(undefined)).toBe("null");
  });
});
