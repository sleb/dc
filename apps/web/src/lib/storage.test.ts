import { expect, test } from "bun:test";
import { keys, safeLocal } from "./storage";
import { t } from "../i18n/t";

test("T25 storage keys follow LLD 7 section 6.1, and a throwing storage reads as empty", () => {
  expect(keys.draft("g")).toBe("dc.draft.g");
  expect(keys.votes("g")).toBe("dc.votes.g");
  expect(keys.selection("g", 3)).toBe("dc.sel.g.3");
  expect(keys.intent("g", "draft")).toBe("dc.intent.g.draft");
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("denied"); } });
  try {
    expect(safeLocal.get("x")).toBeNull();
    expect(() => safeLocal.set("x", "1")).not.toThrow();
    expect(() => safeLocal.remove("x")).not.toThrow();
  } finally {
    if (real) Object.defineProperty(globalThis, "localStorage", real);
  }
});

test("i18n: t() fills {params}", () => {
  expect(t("needsLink.rateLimited", { sec: 90 })).toContain("90");
  expect(t("blocked.outdated.title")).toBe("Update required");
});
