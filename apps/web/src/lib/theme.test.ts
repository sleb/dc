import { beforeEach, describe, expect, test } from "bun:test";
import { memoryStorage } from "../../test/fakes/fakeStorage";
import { keys } from "./storage";
import { applyTheme, readTheme, type ThemeChoice } from "./theme";

// T1 (LLD 7 sections 1 and 9.1): the three-state theme override. `dc.theme` stores the choice, `data-theme` follows it
// (absent for System), and the two `theme-color` metas flip with the resolved scheme.
const head = () =>
  (document.head.innerHTML =
    '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fafaf7" />' +
    '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#121212" />');
const metas = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];

beforeEach(() => {
  head();
  delete document.documentElement.dataset["theme"];
});

describe("theme (T1, LLD 7 section 9.1)", () => {
  test("a malformed or absent stored value reads as System", () => {
    const local = memoryStorage();
    expect(readTheme(local)).toBe("system");
    local.set(keys.theme, "rainbow");
    expect(readTheme(local)).toBe("system");
    local.set(keys.theme, "dark");
    expect(readTheme(local)).toBe("dark");
  });

  test("applyTheme stores the choice, sets data-theme for light/dark and removes it for System", () => {
    const local = memoryStorage();
    for (const choice of ["light", "dark", "system"] as ThemeChoice[]) {
      applyTheme(choice, { local, root: document.documentElement, metas: metas(), systemDark: false });
      expect(local.get(keys.theme)).toBe(choice);
      expect(document.documentElement.dataset["theme"]).toBe(choice === "system" ? undefined : choice);
    }
  });

  test("two theme-color metas flip with the chosen scheme and return to the media pair for System", () => {
    const local = memoryStorage();
    applyTheme("dark", { local, root: document.documentElement, metas: metas(), systemDark: false });
    expect(metas().map((m) => m.content)).toEqual(["#121212", "#121212"]);
    applyTheme("light", { local, root: document.documentElement, metas: metas(), systemDark: true });
    expect(metas().map((m) => m.content)).toEqual(["#fafaf7", "#fafaf7"]);
    applyTheme("system", { local, root: document.documentElement, metas: metas(), systemDark: true });
    expect(metas().map((m) => m.content)).toEqual(["#fafaf7", "#121212"]);
    expect(metas().map((m) => m.media)).toEqual(["(prefers-color-scheme: light)", "(prefers-color-scheme: dark)"]);
  });

  test("applyTheme leaves color-scheme to CSS", () => {
    const local = memoryStorage();
    applyTheme("dark", { local, root: document.documentElement, metas: metas(), systemDark: false });
    expect(document.documentElement.style.colorScheme).toBe("");
  });
});
