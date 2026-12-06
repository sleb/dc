// The three-state theme override (LLD 7 sections 1 and 9.1): `dc.theme` stores System / Light / Dark, `data-theme` on
// <html> applies Light/Dark (absent for System), CSS owns `color-scheme`, and the two `theme-color` metas follow.
import { keys, safeLocal, type SafeStorage } from "./storage";

export type ThemeChoice = "system" | "light" | "dark";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

const isChoice = (value: string | null): value is ThemeChoice => value === "system" || value === "light" || value === "dark";

/** A malformed or absent stored value reads as System, so a hand-edited key cannot break boot. */
export const readTheme = (local: Pick<SafeStorage, "get">): ThemeChoice => {
  const value = local.get(keys.theme);
  return isChoice(value) ? value : "system";
};

export const THEME_COLOR = { light: "#fafaf7", dark: "#121212" } as const;

export type ThemeDeps = {
  local: Pick<SafeStorage, "set">;
  root: HTMLElement;
  metas: HTMLMetaElement[];
  systemDark: boolean;
};

const systemDeps = (): ThemeDeps => ({
  local: safeLocal,
  root: document.documentElement,
  metas: [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')],
  systemDark: window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
});

/**
 * Writes the choice, applies `data-theme` and keeps the two theme-color metas in step. `color-scheme` is deliberately not
 * touched: the stylesheet's `:root[data-theme]` rules own it, so a JS-only screen reader sees the same scheme.
 */
export function applyTheme(choice: ThemeChoice, deps: ThemeDeps = systemDeps()): void {
  deps.local.set(keys.theme, choice);
  if (choice === "system") delete deps.root.dataset["theme"];
  else deps.root.dataset["theme"] = choice;

  const [first, second] = deps.metas;
  if (choice === "system") {
    if (first) {
      first.content = THEME_COLOR.light;
      first.media = "(prefers-color-scheme: light)";
    }
    if (second) {
      second.content = THEME_COLOR.dark;
      second.media = "(prefers-color-scheme: dark)";
    }
    return;
  }
  const content = THEME_COLOR[choice];
  for (const meta of deps.metas) {
    meta.content = content;
    meta.media = "";
  }
}

/** Boot: apply the stored choice before React renders (LLD 7 risk 5: no flash of the wrong scheme). */
export const applyStoredTheme = (): void => applyTheme(readTheme(safeLocal));
