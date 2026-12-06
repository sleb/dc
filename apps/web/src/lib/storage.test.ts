import { expect, test } from "bun:test";
import { clearGameLocal, keys, safeLocal } from "./storage";
import { t } from "../i18n/t";
import { memoryStorage } from "../../test/fakes/fakeStorage";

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
    expect(safeLocal.keys()).toEqual([]);
  } finally {
    if (real) Object.defineProperty(globalThis, "localStorage", real);
  }
});

// C1 (WC15): the game-local keys of one game, and never another game's.
test("C1 clearGameLocal removes only this game's draft, votes, selections and intents", () => {
  const local = memoryStorage();
  const tab = memoryStorage();
  local.set(keys.draft("g"), "d");
  local.set(keys.votes("g"), "v");
  local.set(keys.draft("other"), "keep");
  local.set(`dc.sel.g.1`, "s");
  local.set(`dc.sel.g.12`, "s");
  local.set(`dc.sel.other.1`, "keep");
  tab.set(`dc.intent.g.host`, "i");
  tab.set(`dc.intent.g.vote:2`, "i");
  tab.set(`dc.intent.other.host`, "keep");
  clearGameLocal("g", local, tab);
  expect(local.keys().sort()).toEqual(["dc.draft.other", "dc.sel.other.1"]);
  expect(tab.keys().sort()).toEqual(["dc.intent.other.host"]);
});


test("i18n: t() fills {params}", () => {
  expect(t("needsLink.rateLimited", { sec: 90 })).toContain("90");
  expect(t("blocked.outdated.title")).toBe("Update required");
});
