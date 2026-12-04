import { describe, expect, test } from "bun:test";
import { lastLineOf, messageOf, objectOf, parseFlags, stringOf } from "./cli";

describe("script value helpers", () => {
  test("objectOf and stringOf narrow a JSON value", () => {
    expect(objectOf({ a: 1 })).toEqual({ a: 1 });
    expect(objectOf(null)).toEqual({});
    expect(objectOf("x")).toEqual({});
    expect(stringOf("x")).toBe("x");
    expect(stringOf(1)).toBe("");
  });

  test("messageOf and lastLineOf give one printable line", () => {
    expect(messageOf(new Error("boom"))).toBe("boom");
    expect(messageOf("boom")).toBe("boom");
    expect(lastLineOf("a\n\nb\n")).toBe("b");
    expect(lastLineOf("")).toBe("(no message)");
  });
});

describe("parseFlags", () => {
  const spec = {
    project: { kind: "string" as const, required: true },
    "channel-name": { kind: "string" as const, default: "dc-owner" },
    "timeout-min": { kind: "int" as const, default: 30, min: 0, unit: "whole number of minutes" },
  };

  test("reads string and int flags and applies defaults", () => {
    expect(parseFlags(["--project", "p1", "--timeout-min", "5"], spec)).toEqual({ project: "p1", "channel-name": "dc-owner", "timeout-min": 5 });
  });

  test("an unknown flag, a missing value or a bad int is an error message", () => {
    expect(parseFlags(["--bogus", "x"], spec)).toBe("unknown argument: --bogus");
    expect(parseFlags(["--project"], spec)).toBe("--project needs a value");
    expect(parseFlags(["--project", "p", "--timeout-min", "-1"], spec)).toBe("--timeout-min needs a whole number of minutes");
    expect(parseFlags(["--project", "p", "--timeout-min", "1.5"], spec)).toBe("--timeout-min needs a whole number of minutes");
  });

  test("a required flag with no value is named", () => {
    expect(parseFlags([], spec)).toBe("--project is required");
  });
});
